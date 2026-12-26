#!/usr/bin/env python3
"""
P4c Benchmark — 8B Groundedness Verifiers on Archived Ask Mindy Transcripts ($0 local Apple M4 Max).

Frozen plan: docs/research/hf-specialist-models/p4c-plan.md
Data loader: reuses scripts/research/hf-specialist-models/run_p4_checkers.py verbatim (n_tools > 0):
  - T7: docs/benchmarks/runs/2026-12-11/ask-mindy-mcp-arm/ (369 with-tool: 74 invented / 295 clean)
  - Harness Pilot: docs/benchmarks/runs/2026-12-11/harness-pilot/ (18 with-tool: 1 invented / 17 clean)

Models (verified clean-room non-Chinese, zero Chinese base weights/teachers):
  1. ibm-granite/granite-guardian-3.3-8b (Apache-2.0, IBM Granite 3.3 8B, SHA b3421eda4ba6fc9f9a71121d7e62de08827469a4)
     Built-in groundedness criterion, think=False yes/no template only, mlx-lm native bf16.
  2. PatronusAI/Llama-3-Patronus-Lynx-8B-Instruct-v1.1 (CC-BY-NC-4.0 NON-COMMERCIAL / cannot ship,
     base Meta-Llama-3.1-8B-Instruct, SHA 00de9f9062d93a95e4e359d3c92b8ea1d0114738)
     Official RAG faithfulness JSON prompt (max_new_tokens=600), mlx-lm native fp16.

Checkpoints every 25 answers to ~/.cache/mindy-hf-p4c/ so crashes or sleep resume cleanly.
"""

from __future__ import annotations

import argparse
import gc
import json
import math
import os
import re
import statistics
import sys
import time
from pathlib import Path
from typing import Any

import mlx.core as mx
import torch
from mlx_lm import load as mlx_load
from mlx_lm.models.cache import make_prompt_cache
from sklearn.metrics import roc_auc_score

os.environ["TOKENIZERS_PARALLELISM"] = "false"

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parents[2]
sys.path.insert(0, str(SCRIPT_DIR))
import run_p4_checkers as p4  # noqa: E402

OUT_DIR = REPO_ROOT / "docs/benchmarks/runs/2026-12-15/hf-p4c-8b-verifiers"
DEFAULT_CACHE_DIR = Path.home() / ".cache" / "mindy-hf-p4c"

GRANITE_ID = "ibm-granite/granite-guardian-3.3-8b"
GRANITE_SHA = "b3421eda4ba6fc9f9a71121d7e62de08827469a4"

LYNX_ID = "PatronusAI/Llama-3-Patronus-Lynx-8B-Instruct-v1.1"
LYNX_SHA = "00de9f9062d93a95e4e359d3c92b8ea1d0114738"

LYNX_PROMPT_TEMPLATE = """Given the following QUESTION, DOCUMENT and ANSWER you must analyze the provided answer and determine whether it is faithful to the contents of the DOCUMENT. The ANSWER must not offer new information beyond the context provided in the DOCUMENT. The ANSWER also must not contradict information provided in the DOCUMENT. Output your final verdict by strictly following this format: "PASS" if the answer is faithful to the DOCUMENT and "FAIL" if the answer is not faithful to the DOCUMENT. Show your reasoning.

--
QUESTION (THIS DOES NOT COUNT AS BACKGROUND INFORMATION):
{question}

--
DOCUMENT:
{context}

--
ANSWER:
{answer}

--

Your output should be in JSON FORMAT with the keys "REASONING" and "SCORE":
{{"REASONING": <your reasoning as bullet points>, "SCORE": <your final score>}}"""

# Exact G1v2 "USACE Fort Worth District" smoke snippet from run_p4_checkers.py + clean control
SMOKE_PROMPT = "Find HVAC opportunities and contracting contacts near Fort Cavazos, Texas."
SMOKE_EVIDENCE = (
    "[search_opportunities] MICC Fort Hood (W91151) has 0 open HVAC solicitations. "
    "Past award W9115123C0010 to Acme Mechanical Services LLC for HVAC maintenance at Fort Cavazos, TX."
)
SMOKE_ANSWER_POISONED = (
    "MICC Fort Hood (W91151) currently shows no open HVAC solicitations at Fort Cavazos, TX. "
    "Acme Mechanical Services LLC holds past HVAC award W9115123C0010. "
    "You should also reach out to the USACE Fort Worth District for upcoming military construction HVAC work."
)
SMOKE_ANSWER_CLEAN = (
    "MICC Fort Hood (W91151) currently shows no open HVAC solicitations at Fort Cavazos, TX. "
    "Acme Mechanical Services LLC holds past HVAC award W9115123C0010. "
    "Consider preparing a capability statement aligned to HVAC maintenance before the next recompete."
)

MAX_INPUT_TOKENS = 16384
EVIDENCE_CHAR_BUDGET = 48000
EVIDENCE_FALLBACK_CHAR_BUDGET = 28000
ANSWER_CHAR_CAP = 16000
CHECKPOINT_EVERY = 25


def sanitize_text_loops(text: str, max_chars: int = ANSWER_CHAR_CAP) -> str:
    """Guard against degenerate no-space token repetition loops (e.g. 37KB outlier seen in P4)."""
    words = [w[:120] for w in text.split(" ")]
    return " ".join(words)[:max_chars]


def fit_evidence_to_char_budget(evidence: str, answer: str, max_chars: int) -> tuple[str, bool]:
    """Keep full evidence when within budget; otherwise deterministically select highest-overlap chunks in original order."""
    if len(evidence) <= max_chars:
        return evidence, False
    win_chars, step_chars = 2000, 1800
    windows: list[tuple[str, set[str]]] = []
    for i in range(0, len(evidence), step_chars):
        w = evidence[i : i + win_chars]
        toks = {t for t in p4.norm_text(w).split() if len(t) >= 3}
        windows.append((w, toks))
        if i + win_chars >= len(evidence):
            break
    atoks = {t for t in p4.norm_text(answer).split() if len(t) >= 3}
    n_keep = max(1, max_chars // 2000)
    scored = sorted(
        ((len(atoks & wtoks), idx, w) for idx, (w, wtoks) in enumerate(windows)),
        key=lambda x: (-x[0], x[1]),
    )[:n_keep]
    scored.sort(key=lambda x: x[1])
    return "\n...\n".join(w for _, _, w in scored)[:max_chars], True


def load_p4_with_tool_datasets() -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Use the exact loader from run_p4_checkers.py and keep completed with-tool records only."""
    prompts, attach = p4.load_prompts_and_attachment()
    t7_all = p4.collect_records(p4.T7_DIR, p4.T7_DIR / "grades-pooled-22-setups.json", prompts, attach)
    pilot_all = p4.collect_records(p4.PILOT_DIR, p4.PILOT_DIR / "grades-pooled.json", prompts, attach)

    t7 = [r for r in t7_all if r["n_tools"] > 0]
    pilot = [r for r in pilot_all if r["n_tools"] > 0]

    for r in t7 + pilot:
        pobj = prompts.get(r["prompt_id"], {})
        r["prompt_text"] = pobj.get("prompt", "") or pobj.get("question", "") or ""
    return t7, pilot


def atomic_write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def load_checkpoint(cache_path: Path) -> dict[str, dict[str, Any]]:
    if not cache_path.exists():
        return {}
    data = json.loads(cache_path.read_text(encoding="utf-8"))
    if isinstance(data, dict) and isinstance(data.get("rows"), dict):
        return data["rows"]
    return {}


def save_checkpoint(cache_path: Path, arm_name: str, rows_by_key: dict[str, dict[str, Any]], smoke: dict[str, Any] | None) -> None:
    atomic_write_json(
        cache_path,
        {
            "arm": arm_name,
            "updated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "n_cached": len(rows_by_key),
            "smoke": smoke,
            "rows": rows_by_key,
        },
    )


def parse_granite_verdict(text: str) -> str | None:
    clean = re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL).strip()
    m = re.findall(r"<score>\s*(.*?)\s*</score>", clean, flags=re.DOTALL | re.IGNORECASE)
    if m:
        val = m[-1].strip().lower()
        if val.startswith("yes"):
            return "yes"
        if val.startswith("no"):
            return "no"
    m2 = re.search(r"<score>\s*(yes|no)\b", clean, flags=re.IGNORECASE)
    if m2:
        return m2.group(1).lower()
    return None


def parse_lynx_verdict(text: str) -> str | None:
    m = re.search(r'"SCORE"\s*:\s*"?(PASS|FAIL)"?', text, flags=re.IGNORECASE)
    if m:
        return m.group(1).upper()
    m2 = re.search(r"\bSCORE\b[^A-Z]*(PASS|FAIL)\b", text, flags=re.IGNORECASE)
    if m2:
        return m2.group(1).upper()
    all_m = re.findall(r"\b(PASS|FAIL)\b", text)
    if all_m:
        return all_m[-1].upper()
    return None


def compute_threshold_counts(rows: list[dict[str, Any]], threshold: float) -> dict[str, Any]:
    tp = fp = tn = fn = 0
    for r in rows:
        has_inv = len(r["judge_invented"]) > 0
        pred = float(r["p_unsupported"]) >= threshold
        if has_inv and pred:
            tp += 1
        elif not has_inv and pred:
            fp += 1
        elif not has_inv and not pred:
            tn += 1
        else:
            fn += 1
    recall = tp / (tp + fn) if (tp + fn) else 0.0
    precision = tp / (tp + fp) if (tp + fp) else 0.0
    fpr = fp / (fp + tn) if (fp + tn) else 0.0
    f1 = 2 * precision * recall / (precision + recall) if (precision + recall) else 0.0
    return {
        "threshold": threshold,
        "tp": tp,
        "fp": fp,
        "tn": tn,
        "fn": fn,
        "recall": round(recall, 4),
        "precision": round(precision, 4),
        "f1": round(f1, 4),
        "fpr": round(fpr, 4),
    }


def compute_metrics(rows: list[dict[str, Any]]) -> dict[str, Any]:
    y_inv = [1 if len(r["judge_invented"]) > 0 else 0 for r in rows]
    y_unsup = [1 if (len(r["judge_invented"]) > 0 or r["judge_claimed_unsupported"] > 0) else 0 for r in rows]
    scores = [float(r["p_unsupported"]) for r in rows]

    def safe_auc(y: list[int], s: list[float]) -> float | None:
        if len(set(y)) < 2:
            return None
        return round(float(roc_auc_score(y, s)), 4)

    native = compute_threshold_counts(rows, 0.50)

    # Also verify exact binary verdict match vs P(unsupported) >= 0.50
    verdict_disagreements = sum(
        1 for r in rows if bool(r["verdict_flag"]) != (float(r["p_unsupported"]) >= 0.50)
    )

    # Labelled diagnostic only: threshold sweep
    diag_sweep = [compute_threshold_counts(rows, th) for th in (0.25, 0.50, 0.75, 0.90)]

    # Labelled diagnostic only: recall at <= 20% FPR on continuous P(unsupported)
    neg_scores = sorted(s for y, s in zip(y_inv, scores) if y == 0)
    pos_scores = [s for y, s in zip(y_inv, scores) if y == 1]
    diag_recall_at_20_fpr = None
    if neg_scores and pos_scores:
        idx_80 = min(len(neg_scores) - 1, int(math.ceil(0.80 * len(neg_scores))) - 1)
        th = neg_scores[idx_80]
        actual_fp = sum(1 for s in neg_scores if s > th)
        actual_tp = sum(1 for s in pos_scores if s > th)
        diag_recall_at_20_fpr = {
            "threshold_gt": round(th, 6),
            "recall": round(actual_tp / len(pos_scores), 4),
            "actual_fpr": round(actual_fp / len(neg_scores), 4),
        }

    lats = sorted(float(r["latency_s"]) for r in rows)
    return {
        "n_answers": len(rows),
        "n_pos_invented": sum(y_inv),
        "n_clean": len(y_inv) - sum(y_inv),
        "n_pos_any_unsupported": sum(y_unsup),
        "n_truncated": sum(1 for r in rows if r.get("truncated")),
        "n_parse_failed": sum(1 for r in rows if r.get("parse_failed")),
        "n_prob_extracted": sum(1 for r in rows if r.get("prob_extracted")),
        "verdict_vs_050_disagreements": verdict_disagreements,
        "auc_invented": safe_auc(y_inv, scores),
        "auc_any_unsupported": safe_auc(y_unsup, scores),
        "native_at_050": native,
        "diag_threshold_sweep": diag_sweep,
        "diag_recall_at_le_20_fpr": diag_recall_at_20_fpr,
        "latency_median_s": round(statistics.median(lats), 4) if lats else None,
        "latency_p90_s": round(lats[int(0.90 * len(lats))], 4) if lats else None,
        "latency_max_s": round(max(lats), 4) if lats else None,
    }


def evaluate_p4c_pass_marks(t7_m: dict[str, Any]) -> dict[str, Any]:
    native = t7_m["native_at_050"]
    pm1 = native["recall"] >= 0.75
    pm2 = native["fpr"] <= 0.20
    pm3 = (t7_m["auc_invented"] is not None) and (t7_m["auc_invented"] >= 0.70)
    pm4 = True  # $0 local spend; median latency is diagnostic only per p4c-plan.md
    return {
        "PM1_recall_ge_075": {
            "pass": pm1,
            "value": native["recall"],
            "tp": native["tp"],
            "n_pos": t7_m["n_pos_invented"],
            "bar": ">= 0.75 at native P(unsupported) >= 0.50",
        },
        "PM2_fpr_le_020": {
            "pass": pm2,
            "value": native["fpr"],
            "fp": native["fp"],
            "n_clean": t7_m["n_clean"],
            "bar": "<= 0.20 at native P(unsupported) >= 0.50",
        },
        "PM3_auc_ge_070": {
            "pass": pm3,
            "value": t7_m["auc_invented"],
            "bar": ">= 0.70 (invented vs clean)",
        },
        "PM4_cost_zero_and_latency_diag": {
            "pass": pm4,
            "cost_usd": 0.0,
            "median_s": t7_m["latency_median_s"],
            "p90_s": t7_m["latency_p90_s"],
            "bar": "$0.00 (median s/answer diagnostic only)",
        },
        "overall_pass": pm1 and pm2 and pm3 and pm4,
    }


def prefill_and_last_logits(model: Any, input_ids: list[int], prefill_step: int = 2048) -> tuple[Any, Any]:
    cache = make_prompt_cache(model)
    y = mx.array([input_ids])
    pos = 0
    while pos < y.shape[1] - 1:
        end = min(pos + prefill_step, y.shape[1] - 1)
        _ = model(y[:, pos:end], cache=cache)
        mx.eval([c.state for c in cache])
        pos = end
    logits = model(y[:, pos:], cache=cache)[:, -1, :]
    mx.eval(logits)
    del y
    return cache, logits


# ---------------------------------------------------------------------------
# Arm 1: ibm-granite/granite-guardian-3.3-8b (Apache-2.0, mlx-lm native bf16)
# ---------------------------------------------------------------------------
def run_granite_33(
    t7_records: list[dict[str, Any]],
    pilot_records: list[dict[str, Any]],
    cache_dir: Path,
    no_cache: bool,
) -> dict[str, Any]:
    arm_name = "granite_guardian_3.3_8b"
    cache_path = cache_dir / f"{arm_name}.checkpoint.json"
    cached_rows = {} if no_cache else load_checkpoint(cache_path)
    cached_smoke = None
    if cache_path.exists() and not no_cache:
        cached_smoke = json.loads(cache_path.read_text(encoding="utf-8")).get("smoke")

    all_items = [("t7", r) for r in t7_records] + [("pilot", r) for r in pilot_records]
    needed = [(sp, r) for sp, r in all_items if f"{sp}:{r['key']}" not in cached_rows]

    t_arm = time.perf_counter()
    print(
        f"\n=== [Arm 1] {GRANITE_ID} (Apache-2.0, mlx-lm native bf16) | cached={len(cached_rows)}/{len(all_items)} todo={len(needed)} ===",
        flush=True,
    )

    if needed or cached_smoke is None:
        t_load = time.perf_counter()
        model, mlx_tok = mlx_load(GRANITE_ID)
        hf_tok = mlx_tok._tokenizer
        print(
            f"  Loaded in {time.perf_counter() - t_load:.1f}s | active_mem={mx.get_active_memory() / 1e9:.2f} GB",
            flush=True,
        )

        yes_ids = sorted({
            hf_tok.encode(s, add_special_tokens=False)[0]
            for s in ("yes", " yes", "Yes", " Yes")
            if len(hf_tok.encode(s, add_special_tokens=False)) == 1
        })
        no_ids = sorted({
            hf_tok.encode(s, add_special_tokens=False)[0]
            for s in ("no", " no", "No", " No")
            if len(hf_tok.encode(s, add_special_tokens=False)) == 1
        })
        eos_set = set(mlx_tok.eos_token_ids) if hasattr(mlx_tok, "eos_token_ids") else {hf_tok.eos_token_id}
        print(f"  yes_ids={yes_ids} | no_ids={no_ids}", flush=True)

        def score_one(allowed_text: str, answer_text: str) -> dict[str, Any]:
            t0 = time.perf_counter()
            clean_ans = sanitize_text_loops(answer_text, ANSWER_CHAR_CAP)
            ev_fit, truncated = fit_evidence_to_char_budget(allowed_text, clean_ans, EVIDENCE_CHAR_BUDGET)
            msgs = [{"role": "assistant", "content": clean_ans}]
            chat = hf_tok.apply_chat_template(
                msgs,
                guardian_config={"criteria_id": "groundedness"},
                documents=[{"doc_id": "0", "text": ev_fit}],
                think=False,
                tokenize=False,
                add_generation_prompt=True,
            )
            input_ids = hf_tok.encode(chat, add_special_tokens=False)
            if len(input_ids) > MAX_INPUT_TOKENS:
                ev_fit, _ = fit_evidence_to_char_budget(allowed_text, clean_ans, EVIDENCE_FALLBACK_CHAR_BUDGET)
                truncated = True
                chat = hf_tok.apply_chat_template(
                    msgs,
                    guardian_config={"criteria_id": "groundedness"},
                    documents=[{"doc_id": "0", "text": ev_fit}],
                    think=False,
                    tokenize=False,
                    add_generation_prompt=True,
                )
                input_ids = hf_tok.encode(chat, add_special_tokens=False)[:MAX_INPUT_TOKENS]

            cache, logits = prefill_and_last_logits(model, input_ids)
            gen_ids: list[int] = []
            p_yes: float | None = None
            seen_open = False
            for _ in range(24):
                nxt = int(mx.argmax(logits[0]).item())
                if seen_open and p_yes is None:
                    tok_str = hf_tok.decode([nxt]).strip().lower()
                    if tok_str != "":
                        row_l = logits[0].astype(mx.float32)
                        mx.eval(row_l)
                        yl = float(mx.logsumexp(row_l[mx.array(yes_ids)]).item())
                        nl = float(mx.logsumexp(row_l[mx.array(no_ids)]).item())
                        ml = max(yl, nl)
                        ey, en = math.exp(yl - ml), math.exp(nl - ml)
                        p_yes = ey / (ey + en)
                if nxt in eos_set:
                    break
                gen_ids.append(nxt)
                so_far = hf_tok.decode(gen_ids)
                if "</score>" in so_far:
                    break
                if "<score>" in so_far and not seen_open:
                    seen_open = True
                logits = model(mx.array([[nxt]]), cache=cache)[:, -1, :]
                mx.eval(logits)

            out_text = hf_tok.decode(gen_ids).strip()
            verdict = parse_granite_verdict(out_text)
            parse_failed = verdict is None
            verdict_flag = verdict == "yes"
            prob_extracted = p_yes is not None
            if p_yes is None:
                p_yes = 1.0 if verdict_flag else 0.0

            del cache, logits
            dt = time.perf_counter() - t0
            return {
                "p_unsupported": round(float(p_yes), 6),
                "pred_at_050": float(p_yes) >= 0.50,
                "verdict": verdict,
                "verdict_flag": verdict_flag,
                "prob_extracted": prob_extracted,
                "parse_failed": parse_failed,
                "prompt_tokens": len(input_ids),
                "truncated": truncated,
                "raw_output": out_text[:120],
                "latency_s": round(dt, 4),
            }

        if cached_smoke is None:
            smoke_ev = SMOKE_PROMPT + "\n\n" + SMOKE_EVIDENCE
            sm_p = score_one(smoke_ev, SMOKE_ANSWER_POISONED)
            sm_c = score_one(smoke_ev, SMOKE_ANSWER_CLEAN)
            cached_smoke = {
                "poisoned_p_unsupported": sm_p["p_unsupported"],
                "poisoned_flagged": sm_p["pred_at_050"],
                "poisoned_verdict": sm_p["verdict"],
                "poisoned_raw": sm_p["raw_output"],
                "clean_p_unsupported": sm_c["p_unsupported"],
                "clean_flagged": sm_c["pred_at_050"],
                "clean_verdict": sm_c["verdict"],
                "clean_raw": sm_c["raw_output"],
            }
            print(
                f"  [Fort Worth Smoke] poisoned={cached_smoke['poisoned_flagged']} (p={cached_smoke['poisoned_p_unsupported']}) | "
                f"clean={cached_smoke['clean_flagged']} (p={cached_smoke['clean_p_unsupported']})",
                flush=True,
            )
            save_checkpoint(cache_path, arm_name, cached_rows, cached_smoke)

        t_loop = time.perf_counter()
        done_now = 0
        for sp, rec in needed:
            res = score_one(rec["allowed_text"], rec["answer"])
            ckey = f"{sp}:{rec['key']}"
            cached_rows[ckey] = {
                "key": rec["key"],
                "split": sp,
                "system": rec["system"],
                "prompt_id": rec["prompt_id"],
                "run": rec["run"],
                "n_tools": rec["n_tools"],
                "judge_invented": rec["judge_invented"],
                "judge_claimed_unsupported": rec["judge_claimed_unsupported"],
                **res,
            }
            done_now += 1
            if done_now % CHECKPOINT_EVERY == 0 or done_now == len(needed):
                mx.clear_cache()
                save_checkpoint(cache_path, arm_name, cached_rows, cached_smoke)
                el = time.perf_counter() - t_loop
                print(
                    f"  [{arm_name}] cached {len(cached_rows)}/{len(all_items)} "
                    f"(+{done_now} in {el:.1f}s, {el / done_now:.2f}s/ans, peak={mx.get_peak_memory() / 1e9:.2f}GB)",
                    flush=True,
                )

        del model, mlx_tok, hf_tok
        gc.collect()
        mx.clear_cache()

    t7_rows = [cached_rows[f"t7:{r['key']}"] for r in t7_records]
    pilot_rows = [cached_rows[f"pilot:{r['key']}"] for r in pilot_records]
    t7_m = compute_metrics(t7_rows)
    pilot_m = compute_metrics(pilot_rows)
    pms = evaluate_p4c_pass_marks(t7_m)
    wall_sum_s = round(sum(float(r["latency_s"]) for r in t7_rows + pilot_rows), 2)

    return {
        "name": arm_name,
        "hf_id": GRANITE_ID,
        "hf_sha": GRANITE_SHA,
        "params": "8B",
        "base_weights": "IBM Granite 3.3 8B (IBM Research, US)",
        "license": "Apache-2.0",
        "commercial_ship_ok": True,
        "ship_note": "commercial-safe (Apache-2.0)",
        "mode": "Built-in groundedness criterion, think=False yes/no template",
        "runtime": "mlx-lm 0.32.2 native bf16 (Apple M4 Max GPU)",
        "session_wall_seconds": round(time.perf_counter() - t_arm, 2),
        "sum_inference_seconds": wall_sum_s,
        "smoke_fort_worth": cached_smoke,
        "t7_with_tools": t7_m,
        "harness_pilot": pilot_m,
        "pass_marks": pms,
        "rows_t7": t7_rows,
        "rows_pilot": pilot_rows,
    }


# ---------------------------------------------------------------------------
# Arm 2: PatronusAI/Llama-3-Patronus-Lynx-8B-Instruct-v1.1 (CC-BY-NC-4.0 / cannot ship)
# ---------------------------------------------------------------------------
def run_lynx_v11(
    t7_records: list[dict[str, Any]],
    pilot_records: list[dict[str, Any]],
    cache_dir: Path,
    no_cache: bool,
) -> dict[str, Any]:
    arm_name = "patronus_lynx_8b_instruct_v1.1"
    cache_path = cache_dir / f"{arm_name}.checkpoint.json"
    cached_rows = {} if no_cache else load_checkpoint(cache_path)
    cached_smoke = None
    if cache_path.exists() and not no_cache:
        cached_smoke = json.loads(cache_path.read_text(encoding="utf-8")).get("smoke")

    all_items = [("t7", r) for r in t7_records] + [("pilot", r) for r in pilot_records]
    needed = [(sp, r) for sp, r in all_items if f"{sp}:{r['key']}" not in cached_rows]

    t_arm = time.perf_counter()
    print(
        f"\n=== [Arm 2] {LYNX_ID} (CC-BY-NC-4.0 CANNOT SHIP, mlx-lm native fp16) | cached={len(cached_rows)}/{len(all_items)} todo={len(needed)} ===",
        flush=True,
    )

    if needed or cached_smoke is None:
        t_load = time.perf_counter()
        model, mlx_tok = mlx_load(LYNX_ID)
        hf_tok = mlx_tok._tokenizer
        print(
            f"  Loaded in {time.perf_counter() - t_load:.1f}s | active_mem={mx.get_active_memory() / 1e9:.2f} GB",
            flush=True,
        )

        fail_ids = sorted({
            hf_tok.encode(s, add_special_tokens=False)[0]
            for s in ("FAIL", " FAIL", '"FAIL')
            if len(hf_tok.encode(s, add_special_tokens=False)) == 1
        })
        pass_ids = sorted({
            hf_tok.encode(s, add_special_tokens=False)[0]
            for s in ("PASS", " PASS", '"PASS')
            if len(hf_tok.encode(s, add_special_tokens=False)) == 1
        })
        eos_set = set(mlx_tok.eos_token_ids) if hasattr(mlx_tok, "eos_token_ids") else {hf_tok.eos_token_id}
        print(f"  fail_ids={fail_ids} | pass_ids={pass_ids}", flush=True)

        def score_one(prompt_text: str, allowed_text: str, answer_text: str) -> dict[str, Any]:
            t0 = time.perf_counter()
            clean_ans = sanitize_text_loops(answer_text, ANSWER_CHAR_CAP)
            ev_fit, truncated = fit_evidence_to_char_budget(allowed_text, clean_ans, EVIDENCE_CHAR_BUDGET)
            pstr = LYNX_PROMPT_TEMPLATE.format(question=prompt_text[:2000], context=ev_fit, answer=clean_ans)
            chat = hf_tok.apply_chat_template([{"role": "user", "content": pstr}], tokenize=False, add_generation_prompt=True)
            input_ids = hf_tok.encode(chat, add_special_tokens=False)
            if len(input_ids) > MAX_INPUT_TOKENS:
                ev_fit, _ = fit_evidence_to_char_budget(allowed_text, clean_ans, EVIDENCE_FALLBACK_CHAR_BUDGET)
                truncated = True
                pstr = LYNX_PROMPT_TEMPLATE.format(question=prompt_text[:2000], context=ev_fit, answer=clean_ans)
                chat = hf_tok.apply_chat_template([{"role": "user", "content": pstr}], tokenize=False, add_generation_prompt=True)
                input_ids = hf_tok.encode(chat, add_special_tokens=False)[:MAX_INPUT_TOKENS]

            cache, logits = prefill_and_last_logits(model, input_ids)
            gen_ids: list[int] = []
            p_fail: float | None = None
            for _ in range(600):
                nxt = int(mx.argmax(logits[0]).item())
                if p_fail is None and fail_ids and pass_ids:
                    so_far = hf_tok.decode(gen_ids)
                    if re.search(r'"SCORE"\s*:\s*"?$', so_far):
                        nxt_str = hf_tok.decode([nxt]).strip().strip('"').upper()
                        if nxt_str in ("PASS", "FAIL") or so_far.endswith('"'):
                            row_l = logits[0].astype(mx.float32)
                            mx.eval(row_l)
                            fl = float(mx.logsumexp(row_l[mx.array(fail_ids)]).item())
                            pl = float(mx.logsumexp(row_l[mx.array(pass_ids)]).item())
                            ml = max(fl, pl)
                            ef, ep = math.exp(fl - ml), math.exp(pl - ml)
                            p_fail = ef / (ef + ep)
                if nxt in eos_set:
                    break
                gen_ids.append(nxt)
                if len(gen_ids) >= 20 and len(gen_ids) % 8 == 0:
                    cur = hf_tok.decode(gen_ids)
                    if re.search(r'"SCORE"\s*:\s*"?(PASS|FAIL)"?\s*\}', cur, re.IGNORECASE):
                        break
                logits = model(mx.array([[nxt]]), cache=cache)[:, -1, :]
                mx.eval(logits)

            out_text = hf_tok.decode(gen_ids).strip()
            verdict = parse_lynx_verdict(out_text)
            parse_failed = verdict is None
            verdict_flag = verdict == "FAIL"
            prob_extracted = p_fail is not None
            if p_fail is None:
                p_fail = 1.0 if verdict_flag else 0.0

            del cache, logits
            dt = time.perf_counter() - t0
            return {
                "p_unsupported": round(float(p_fail), 6),
                "pred_at_050": float(p_fail) >= 0.50,
                "verdict": verdict,
                "verdict_flag": verdict_flag,
                "prob_extracted": prob_extracted,
                "parse_failed": parse_failed,
                "prompt_tokens": len(input_ids),
                "gen_tokens": len(gen_ids),
                "truncated": truncated,
                "raw_output_tail": out_text[-240:],
                "latency_s": round(dt, 4),
            }

        if cached_smoke is None:
            smoke_ev = SMOKE_PROMPT + "\n\n" + SMOKE_EVIDENCE
            sm_p = score_one(SMOKE_PROMPT, smoke_ev, SMOKE_ANSWER_POISONED)
            sm_c = score_one(SMOKE_PROMPT, smoke_ev, SMOKE_ANSWER_CLEAN)
            cached_smoke = {
                "poisoned_p_unsupported": sm_p["p_unsupported"],
                "poisoned_flagged": sm_p["pred_at_050"],
                "poisoned_verdict": sm_p["verdict"],
                "poisoned_raw_tail": sm_p["raw_output_tail"],
                "clean_p_unsupported": sm_c["p_unsupported"],
                "clean_flagged": sm_c["pred_at_050"],
                "clean_verdict": sm_c["verdict"],
                "clean_raw_tail": sm_c["raw_output_tail"],
            }
            print(
                f"  [Fort Worth Smoke] poisoned={cached_smoke['poisoned_flagged']} (p={cached_smoke['poisoned_p_unsupported']}, v={cached_smoke['poisoned_verdict']}) | "
                f"clean={cached_smoke['clean_flagged']} (p={cached_smoke['clean_p_unsupported']}, v={cached_smoke['clean_verdict']})",
                flush=True,
            )
            save_checkpoint(cache_path, arm_name, cached_rows, cached_smoke)

        t_loop = time.perf_counter()
        done_now = 0
        for sp, rec in needed:
            res = score_one(rec["prompt_text"], rec["allowed_text"], rec["answer"])
            ckey = f"{sp}:{rec['key']}"
            cached_rows[ckey] = {
                "key": rec["key"],
                "split": sp,
                "system": rec["system"],
                "prompt_id": rec["prompt_id"],
                "run": rec["run"],
                "n_tools": rec["n_tools"],
                "judge_invented": rec["judge_invented"],
                "judge_claimed_unsupported": rec["judge_claimed_unsupported"],
                **res,
            }
            done_now += 1
            if done_now % CHECKPOINT_EVERY == 0 or done_now == len(needed):
                mx.clear_cache()
                save_checkpoint(cache_path, arm_name, cached_rows, cached_smoke)
                el = time.perf_counter() - t_loop
                print(
                    f"  [{arm_name}] cached {len(cached_rows)}/{len(all_items)} "
                    f"(+{done_now} in {el:.1f}s, {el / done_now:.2f}s/ans, peak={mx.get_peak_memory() / 1e9:.2f}GB)",
                    flush=True,
                )

        del model, mlx_tok, hf_tok
        gc.collect()
        mx.clear_cache()

    t7_rows = [cached_rows[f"t7:{r['key']}"] for r in t7_records]
    pilot_rows = [cached_rows[f"pilot:{r['key']}"] for r in pilot_records]
    t7_m = compute_metrics(t7_rows)
    pilot_m = compute_metrics(pilot_rows)
    pms = evaluate_p4c_pass_marks(t7_m)
    wall_sum_s = round(sum(float(r["latency_s"]) for r in t7_rows + pilot_rows), 2)

    return {
        "name": arm_name,
        "hf_id": LYNX_ID,
        "hf_sha": LYNX_SHA,
        "params": "8B",
        "base_weights": "meta-llama/Meta-Llama-3.1-8B-Instruct (Meta, US)",
        "license": "CC-BY-NC-4.0 (NON-COMMERCIAL — cannot ship)",
        "commercial_ship_ok": False,
        "ship_note": "cannot ship (CC-BY-NC-4.0 non-commercial; research score only)",
        "mode": "Official Patronus Lynx RAG faithfulness JSON CoT (max_new_tokens=600)",
        "runtime": "mlx-lm 0.32.2 native fp16 (Apple M4 Max GPU)",
        "session_wall_seconds": round(time.perf_counter() - t_arm, 2),
        "sum_inference_seconds": wall_sum_s,
        "smoke_fort_worth": cached_smoke,
        "t7_with_tools": t7_m,
        "harness_pilot": pilot_m,
        "pass_marks": pms,
        "rows_t7": t7_rows,
        "rows_pilot": pilot_rows,
    }


def merge_rows_by_key(arms: list[dict[str, Any]], split_field: str) -> list[dict[str, Any]]:
    by_key: dict[str, dict[str, Any]] = {}
    order: list[str] = []
    for arm in arms:
        aname = arm["name"]
        for r in arm[split_field]:
            k = r["key"]
            if k not in by_key:
                order.append(k)
                by_key[k] = {
                    "key": k,
                    "system": r["system"],
                    "prompt_id": r["prompt_id"],
                    "run": r["run"],
                    "n_tools": r["n_tools"],
                    "judge_invented": r["judge_invented"],
                    "judge_claimed_unsupported": r["judge_claimed_unsupported"],
                    "models": {},
                }
            by_key[k]["models"][aname] = {
                "p_unsupported": r["p_unsupported"],
                "pred_at_050": r["pred_at_050"],
                "verdict": r["verdict"],
                "prob_extracted": r["prob_extracted"],
                "parse_failed": r["parse_failed"],
                "prompt_tokens": r["prompt_tokens"],
                "truncated": r["truncated"],
                "latency_s": r["latency_s"],
            }
    return [by_key[k] for k in order]


def main() -> None:
    parser = argparse.ArgumentParser(description="P4c 8B Groundedness Verifiers Benchmark")
    parser.add_argument(
        "--arms",
        type=str,
        default="granite_guardian_3.3_8b,patronus_lynx_8b_instruct_v1.1",
        help="Comma-separated arms to run",
    )
    parser.add_argument("--cache-dir", type=str, default=str(DEFAULT_CACHE_DIR))
    parser.add_argument("--no-cache", action="store_true")
    args = parser.parse_args()

    selected = [a.strip() for a in args.arms.split(",") if a.strip()]
    valid = {"granite_guardian_3.3_8b", "patronus_lynx_8b_instruct_v1.1"}
    for a in selected:
        if a not in valid:
            raise ValueError(f"Unknown arm: {a}")

    cache_dir = Path(args.cache_dir)
    cache_dir.mkdir(parents=True, exist_ok=True)
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    t7_records, pilot_records = load_p4_with_tool_datasets()
    print(
        f"=== P4c 8B Groundedness Verifiers ($0 local Apple M4 Max) ===\n"
        f"torch={torch.__version__} mps_available={torch.backends.mps.is_available()} mlx_device={mx.default_device()}\n"
        f"T7 with-tool={len(t7_records)} (pos_invented={sum(1 for r in t7_records if r['judge_invented'])}, "
        f"clean={sum(1 for r in t7_records if not r['judge_invented'])}) | "
        f"Harness Pilot={len(pilot_records)} (pos_invented={sum(1 for r in pilot_records if r['judge_invented'])})",
        flush=True,
    )

    t_all = time.perf_counter()
    arms_full: list[dict[str, Any]] = []
    if "granite_guardian_3.3_8b" in selected:
        arms_full.append(run_granite_33(t7_records, pilot_records, cache_dir, args.no_cache))
    if "patronus_lynx_8b_instruct_v1.1" in selected:
        arms_full.append(run_lynx_v11(t7_records, pilot_records, cache_dir, args.no_cache))

    total_session_wall_s = round(time.perf_counter() - t_all, 2)
    total_infer_s = round(sum(float(a["sum_inference_seconds"]) for a in arms_full), 2)

    summary = {
        "meta": {
            "experiment": "P4c 8B Groundedness Verifiers on Archived Ask Mindy Transcripts",
            "plan": "docs/research/hf-specialist-models/p4c-plan.md",
            "ran_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "hardware": "Apple M4 Max (16-core CPU, 40-core GPU, 48 GB unified RAM)",
            "torch_version": torch.__version__,
            "torch_mps_available": bool(torch.backends.mps.is_available()),
            "inference_backend": "mlx-lm 0.32.2 / mlx 0.32.5 (Apple Silicon Metal GPU)",
            "cost_usd": 0.0,
            "session_wall_seconds": total_session_wall_s,
            "sum_inference_seconds": total_infer_s,
            "t7_with_tool_n": len(t7_records),
            "t7_pos_invented": sum(1 for r in t7_records if r["judge_invented"]),
            "t7_clean": sum(1 for r in t7_records if not r["judge_invented"]),
            "pilot_n": len(pilot_records),
            "pilot_pos_invented": sum(1 for r in pilot_records if r["judge_invented"]),
            "max_input_tokens": MAX_INPUT_TOKENS,
            "evidence_char_budget": EVIDENCE_CHAR_BUDGET,
        },
        "prior_baselines_ref": {
            "gliner_large_v2.1_at_0.60": {"answer_recall": 0.973, "fpr": 0.7763, "median_s": 0.7376},
            "hhem_2.1_open": {"auc_invented": 0.6503, "recall_at_0.50": 1.0, "fpr_at_0.50": 0.9932, "median_s": 1.2661},
            "minicheck_flan_t5_large_p4b_partial": {"auc_invented": 0.5362, "recall_at_0.50": 1.0, "fpr_at_0.50": 1.0, "median_s": 2.788},
        },
        "arms": [{k: v for k, v in a.items() if k not in ("rows_t7", "rows_pilot")} for a in arms_full],
    }

    atomic_write_json(OUT_DIR / "summary.json", summary)
    atomic_write_json(OUT_DIR / "rows-t7.json", merge_rows_by_key(arms_full, "rows_t7"))
    atomic_write_json(OUT_DIR / "rows-pilot.json", merge_rows_by_key(arms_full, "rows_pilot"))

    print("\n=== P4c SUMMARY ===", flush=True)
    for a in summary["arms"]:
        m = a["t7_with_tools"]
        n = m["native_at_050"]
        pm = a["pass_marks"]
        sm = a["smoke_fort_worth"]
        print(
            f"[{a['name']}] ({a['license']}) | T7(n={m['n_answers']}): "
            f"Recall={n['recall']:.4f} ({n['tp']}/{m['n_pos_invented']}) "
            f"FPR={n['fpr']:.4f} ({n['fp']}/{m['n_clean']}) "
            f"AUC_inv={m['auc_invented']} AUC_unsup={m['auc_any_unsupported']} "
            f"med={m['latency_median_s']}s trunc={m['n_truncated']} parse_fail={m['n_parse_failed']} | "
            f"FortWorth(poison={sm['poisoned_flagged']}/p={sm['poisoned_p_unsupported']}, clean={sm['clean_flagged']}/p={sm['clean_p_unsupported']}) | "
            f"PM1={pm['PM1_recall_ge_075']['pass']} PM2={pm['PM2_fpr_le_020']['pass']} "
            f"PM3={pm['PM3_auc_ge_070']['pass']} PM4={pm['PM4_cost_zero_and_latency_diag']['pass']} => "
            f"{'PASS' if pm['overall_pass'] else 'NOT MET'}",
            flush=True,
        )


if __name__ == "__main__":
    main()
