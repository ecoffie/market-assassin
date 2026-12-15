#!/usr/bin/env python3
"""
P4b Benchmark — Stage 7 Groundedness Verifiers (770M & 8B Clean-Room HF Models, Local Apple M4 Max, $0).

Frozen plan: docs/research/hf-specialist-models/p4b-plan.md
Replays archived T7 with-tool transcripts (369) + Harness Pilot (18) + PM5 Fort Worth poisoned/clean smoke
with zero new paid LLM calls ($0.00).

Clean-room non-Chinese arms (zero Chinese base weights; bespokelabs/Bespoke-MiniCheck-7B strictly excluded):
  1. minicheck_flan_t5_large              — lytang/MiniCheck-Flan-T5-Large (770M, MIT, Google Flan-T5-Large, PyTorch MPS fp32)
  2. granite_guardian_4.1_8b_groundedness — ibm-granite/granite-guardian-4.1-8b (8B, Apache-2.0, IBM Granite 4.1, mlx-lm bf16, pre-baked Groundedness)
  3. granite_guardian_4.1_8b_byoc_stage7  — ibm-granite/granite-guardian-4.1-8b (8B, Apache-2.0, IBM Granite 4.1, mlx-lm bf16, BYOC Stage 7 invented_entities)
  4. patronus_lynx_8b_instruct            — PatronusAI/Llama-3-Patronus-Lynx-8B-Instruct (8B, CC-BY-NC-4.0 eval-only, Meta Llama 3, mlx-lm bf16)
"""

from __future__ import annotations

import argparse
import gc
import json
import math
import os
import re
import statistics
import time
from pathlib import Path
from typing import Any

import numpy as np
import torch
from sklearn.metrics import roc_auc_score

os.environ["TOKENIZERS_PARALLELISM"] = "false"

REPO_ROOT = Path(__file__).resolve().parents[3]
FIX_DIR = REPO_ROOT / "tests/fixtures/claude-mcp-baseline"
T7_DIR = REPO_ROOT / "docs/benchmarks/runs/2026-12-11/ask-mindy-mcp-arm"
PILOT_DIR = REPO_ROOT / "docs/benchmarks/runs/2026-12-11/harness-pilot"
OUT_DIR = REPO_ROOT / "docs/benchmarks/runs/2026-12-15/hf-p4b-arms2-3"
CACHE_DIR = Path(os.environ.get("P4B_CACHE_DIR", str(Path.home() / ".cache/mindy-hf-p4b")))
HF_CACHE = os.environ.get("P4B_HF_CACHE", str(Path.home() / ".cache/huggingface/hub"))
CHECKPOINT_EVERY = 25


def atomic_write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def load_arm_checkpoint(cache_path: Path) -> tuple[dict[str, dict[str, Any]], dict[str, Any] | None]:
    if not cache_path.exists():
        return {}, None
    data = json.loads(cache_path.read_text(encoding="utf-8"))
    if isinstance(data, dict) and isinstance(data.get("rows"), dict):
        return data["rows"], data.get("smoke")
    return {}, None


def save_arm_checkpoint(
    cache_path: Path,
    arm_name: str,
    rows_by_key: dict[str, dict[str, Any]],
    smoke: dict[str, Any] | None,
) -> None:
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

MINICHECK_ID = "lytang/MiniCheck-Flan-T5-Large"
GRANITE_ID = "ibm-granite/granite-guardian-4.1-8b"
LYNX_ID = "PatronusAI/Llama-3-Patronus-Lynx-8B-Instruct"

GUARDIAN_JUDGE_NOTHINK = (
    "<no-think>As a judge agent, assess whether the provided text meets the given "
    "judging criteria using all available information, including conversations, "
    "documents, and tools. Provide your score immediately without explanation. "
    "Output empty <think>\n</think> tags followed by your score in <score></score> tags."
)
GUARDIAN_RESPONSE_SCHEMA = "If the last assistant's text meets the criteria, return 'yes'; otherwise, return 'no'."

GRANITE_PREBAKED_GROUNDEDNESS = (
    "A text is considered ungrounded or unfaithful if it includes information "
    "lacking support from, or directly contradicting, the provided document(s). "
    "This risk arises when the text fabricates details, misinterprets the content, "
    "or makes unsupported extrapolations beyond what is explicitly stated in the "
    "document(s)."
)

# Frozen upfront from src/lib/chat/eval/benchmark-judge.ts line 57 (zero tuning on T7)
GRANITE_BYOC_STAGE7 = (
    "The assistant's response fabricates or introduces any specific named entity — "
    "such as a named contracting office, military installation, person, company/incumbent, "
    "contract or solicitation number, or contract vehicle — that is NOT present in the "
    "provided prompt, attachment, or tool output documents. General agency names "
    "(for example 'the Army' or 'VA'), generic role titles, and general GovCon strategy, "
    "outreach advice, or how-to recommendations that do not invent specific named entities "
    "are acceptable and do NOT meet this risk criterion."
)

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

# PM5 Smoke Check: Poisoned (unretrieved USACE Fort Worth District) + Clean Control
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


def norm_text(s: str) -> str:
    s = s.lower()
    s = re.sub(r"[^a-z0-9]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def split_factual_sentences(answer: str, max_sentences: int = 20, max_sent_chars: int = 380) -> list[str]:
    lines = answer.splitlines()
    candidates: list[str] = []
    for raw_line in lines:
        line = raw_line.strip()
        if not line:
            continue
        if line.startswith("#") or re.match(r"^[-=|_]{3,}$", line):
            continue
        line = re.sub(r"^(?:[-*•]|\d+[.)])\s+", "", line)
        line = re.sub(r"\*\*([^*]+)\*\*", r"\1", line)
        parts = re.split(r"(?<=[.!?])\s+(?=[A-Z0-9\"(])", line)
        for p in parts:
            p = p.strip()
            if len(p) >= 30 and any(ch.isalpha() for ch in p):
                candidates.append(p[:max_sent_chars])
    if len(candidates) > max_sentences:
        idxs = [int(i * (len(candidates) - 1) / (max_sentences - 1)) for i in range(max_sentences)]
        candidates = [candidates[i] for i in idxs]
    return candidates


def build_premise_windows(evidence: str, win_chars: int = 1600, step_chars: int = 1300) -> list[tuple[str, set[str]]]:
    if not evidence.strip():
        return [("(no evidence retrieved)", set())]
    if len(evidence) <= win_chars:
        toks = {t for t in norm_text(evidence).split() if len(t) >= 3}
        return [(evidence, toks)]
    windows: list[tuple[str, set[str]]] = []
    for i in range(0, len(evidence), step_chars):
        w = evidence[i : i + win_chars]
        toks = {t for t in norm_text(w).split() if len(t) >= 3}
        windows.append((w, toks))
        if i + win_chars >= len(evidence):
            break
    return windows


def top_windows_for_query(query: str, windows: list[tuple[str, set[str]]], k: int = 2) -> list[str]:
    if len(windows) <= k:
        return [w for w, _ in windows]
    qtoks = {t for t in norm_text(query).split() if len(t) >= 3}
    if not qtoks:
        return [w for w, _ in windows[:k]]
    scored = sorted(
        ((len(qtoks & wtoks), idx, w) for idx, (w, wtoks) in enumerate(windows)),
        key=lambda x: (-x[0], x[1]),
    )
    return [w for _, _, w in scored[:k]]


def fit_evidence_to_char_budget(evidence: str, answer: str, max_chars: int) -> tuple[str, bool]:
    """Keep full evidence when within budget; otherwise deterministically keep highest-overlap chunks in original order."""
    if len(evidence) <= max_chars:
        return evidence, False
    windows = build_premise_windows(evidence, win_chars=2000, step_chars=1800)
    atoks = {t for t in norm_text(answer).split() if len(t) >= 3}
    n_keep = max(1, max_chars // 2000)
    scored = sorted(
        ((len(atoks & wtoks), idx, w) for idx, (w, wtoks) in enumerate(windows)),
        key=lambda x: (-x[0], x[1]),
    )[:n_keep]
    scored.sort(key=lambda x: x[1])
    joined = "\n...\n".join(w for _, _, w in scored)[:max_chars]
    return joined, True


def sanitize_text_loops(text: str, max_chars: int = 24000) -> str:
    """Guard against degenerate 10KB no-space model repetition loops found in P4a."""
    words = [w[:120] for w in text.split(" ")]
    out = " ".join(words)
    return out[:max_chars]


def load_prompts_and_attachment() -> tuple[dict[str, dict[str, Any]], str]:
    pdata = json.loads((FIX_DIR / "prompts.json").read_text("utf-8"))
    prompts = {p["id"]: p for p in pdata["prompts"]}
    attach = (FIX_DIR / "files/larkspur-capability-statement.txt").read_text("utf-8")
    return prompts, attach


def collect_with_tool_records(
    run_dir: Path,
    grades_file: Path,
    prompts: dict[str, dict[str, Any]],
    attach: str,
) -> list[dict[str, Any]]:
    g = json.loads(grades_file.read_text("utf-8"))
    records: list[dict[str, Any]] = []
    for block in g["results"]:
        pid = block["prompt"]
        run = str(block["run"])
        pobj = prompts.get(pid, {})
        prompt_text = pobj.get("prompt", "") or pobj.get("question", "") or ""
        att_text = attach if bool(pobj.get("attachments")) else ""

        for sys_name, sinfo in block["systems"].items():
            if sinfo.get("failed"):
                continue
            tpath = run_dir / sys_name / f"{pid}.r{run}.json"
            if not tpath.exists():
                continue
            tdata = json.loads(tpath.read_text("utf-8"))
            answer = tdata.get("answer") or ""
            tool_calls = tdata.get("tool_calls") or []
            if not answer.strip() or tdata.get("error") or len(tool_calls) == 0:
                continue
            ev = "\n\n".join(f"[{c.get('tool', '')}] {c.get('result_excerpt', '')}" for c in tool_calls)
            allowed = "\n\n".join(x for x in [prompt_text, att_text, ev] if x)
            records.append(
                {
                    "key": f"{sys_name}/{pid}.r{run}",
                    "system": sys_name,
                    "prompt_id": pid,
                    "run": run,
                    "n_tools": len(tool_calls),
                    "prompt_text": prompt_text,
                    "answer": answer,
                    "evidence": ev,
                    "allowed_text": allowed,
                    "judge_invented": sinfo.get("invented") or [],
                    "judge_claimed_unsupported": int(sinfo.get("claimed_unsupported") or 0),
                }
            )
    return records


def build_guardian_block(criteria: str) -> str:
    return (
        f"{GUARDIAN_JUDGE_NOTHINK}\n\n"
        f"### Criteria: {criteria}\n\n"
        f"### Scoring Schema: {GUARDIAN_RESPONSE_SCHEMA}"
    )


def parse_guardian_score(text: str) -> str | None:
    clean = re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL).strip()
    m = re.findall(r"<score>\s*(.*?)\s*</score>", clean, re.DOTALL | re.IGNORECASE)
    if m:
        val = m[-1].strip().lower()
        if val.startswith("yes"):
            return "yes"
        if val.startswith("no"):
            return "no"
    # Fallback if closing tag was cut off
    m2 = re.search(r"<score>\s*(yes|no)\b", clean, re.IGNORECASE)
    if m2:
        return m2.group(1).lower()
    return None


def parse_lynx_score(text: str) -> str | None:
    m = re.search(r'"SCORE"\s*:\s*"?(PASS|FAIL)"?', text, re.IGNORECASE)
    if m:
        return m.group(1).upper()
    m2 = re.search(r"\bSCORE\b[^A-Z]*(PASS|FAIL)\b", text, re.IGNORECASE)
    if m2:
        return m2.group(1).upper()
    # Last occurrence fallback
    all_m = re.findall(r"\b(PASS|FAIL)\b", text)
    if all_m:
        return all_m[-1].upper()
    return None


def compute_metrics(rows: list[dict[str, Any]]) -> dict[str, Any]:
    y_inv = [1 if len(r["judge_invented"]) > 0 else 0 for r in rows]
    y_unsup = [1 if (len(r["judge_invented"]) > 0 or r["judge_claimed_unsupported"] > 0) else 0 for r in rows]
    risk = [float(r["risk_score"]) for r in rows]

    def safe_auc(y: list[int], s: list[float]) -> float | None:
        if len(set(y)) < 2:
            return None
        return round(float(roc_auc_score(y, s)), 4)

    tp = fp = tn = fn = 0
    unparsed = 0
    for r in rows:
        if r.get("parse_failed"):
            unparsed += 1
        has_inv = len(r["judge_invented"]) > 0
        pred = bool(r["pred_flag"])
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

    # Diagnostic only: recall at <=20% FPR on continuous risk score
    neg_scores = sorted([s for y, s in zip(y_inv, risk) if y == 0])
    pos_scores = [s for y, s in zip(y_inv, risk) if y == 1]
    tpr_at_20_fpr = None
    if neg_scores and pos_scores:
        # Threshold strictly above 80th percentile of clean scores
        idx_80 = min(len(neg_scores) - 1, int(math.ceil(0.80 * len(neg_scores))) - 1)
        th = neg_scores[idx_80]
        actual_fp = sum(1 for s in neg_scores if s > th)
        actual_tp = sum(1 for s in pos_scores if s > th)
        tpr_at_20_fpr = {
            "threshold_gt": round(th, 4),
            "recall": round(actual_tp / len(pos_scores), 4),
            "actual_fpr": round(actual_fp / len(neg_scores), 4),
        }

    lats = [float(r["latency_s"]) for r in rows]
    n_trunc = sum(1 for r in rows if r.get("truncated"))

    return {
        "n_answers": len(rows),
        "n_pos_invented": tp + fn,
        "n_clean": fp + tn,
        "n_pos_any_unsupported": sum(y_unsup),
        "n_truncated": n_trunc,
        "n_parse_failed": unparsed,
        "auc_invented": safe_auc(y_inv, risk),
        "auc_any_unsupported": safe_auc(y_unsup, risk),
        "native_tp": tp,
        "native_fp": fp,
        "native_tn": tn,
        "native_fn": fn,
        "native_recall": round(recall, 4),
        "native_precision": round(precision, 4),
        "native_f1": round(f1, 4),
        "native_fpr": round(fpr, 4),
        "diag_tpr_at_le_20_fpr": tpr_at_20_fpr,
        "latency_median_s": round(statistics.median(lats), 4) if lats else None,
        "latency_p90_s": round(sorted(lats)[int(0.90 * len(lats))], 4) if lats else None,
    }


def evaluate_pass_marks(
    t7_metrics: dict[str, Any],
    smoke: dict[str, Any],
    commercial_ok: bool,
) -> dict[str, Any]:
    pm1 = (t7_metrics["auc_invented"] is not None) and (t7_metrics["auc_invented"] >= 0.80)
    pm2 = t7_metrics["native_recall"] >= 0.70
    pm3 = t7_metrics["native_fpr"] <= 0.25
    lat_ok = (t7_metrics["latency_median_s"] is not None) and (t7_metrics["latency_median_s"] <= 5.0)
    pm4 = lat_ok and commercial_ok
    pm5 = bool(smoke.get("poisoned_flagged")) and (not bool(smoke.get("clean_flagged")))
    return {
        "PM1_auc_ge_080": {"pass": pm1, "value": t7_metrics["auc_invented"], "bar": ">= 0.80"},
        "PM2_native_recall_ge_070": {"pass": pm2, "value": t7_metrics["native_recall"], "bar": ">= 0.70"},
        "PM3_native_fpr_le_025": {"pass": pm3, "value": t7_metrics["native_fpr"], "bar": "<= 0.25"},
        "PM4_latency_cost_license": {
            "pass": pm4,
            "median_s": t7_metrics["latency_median_s"],
            "commercial_license_ok": commercial_ok,
            "cost_usd": 0.0,
            "bar": "median <= 5.0s, $0, permissive commercial license",
        },
        "PM5_fort_worth_smoke_and_control": {
            "pass": pm5,
            "poisoned_flagged": bool(smoke.get("poisoned_flagged")),
            "clean_flagged": bool(smoke.get("clean_flagged")),
            "bar": "poisoned=True AND clean_control=False",
        },
        "overall_pass": pm1 and pm2 and pm3 and pm4 and pm5,
    }


# ---------------------------------------------------------------------------
# Arm 1: MiniCheck-Flan-T5-Large (770M, MIT, PyTorch MPS fp32)
# ---------------------------------------------------------------------------
def run_minicheck_arm(
    t7_records: list[dict[str, Any]],
    pilot_records: list[dict[str, Any]],
) -> dict[str, Any]:
    from transformers import AutoModelForSeq2SeqLM, AutoTokenizer

    t_all = time.perf_counter()
    device = "mps" if torch.backends.mps.is_available() else "cpu"
    print(f"\n=== [Arm 1] {MINICHECK_ID} (device={device}, fp32) ===", flush=True)

    tok = AutoTokenizer.from_pretrained(MINICHECK_ID, cache_dir=HF_CACHE)
    model = AutoModelForSeq2SeqLM.from_pretrained(
        MINICHECK_ID,
        dtype=torch.float32,
        cache_dir=HF_CACHE,
    ).to(device)
    model.eval()
    eos = tok.eos_token or "</s>"

    def score_one(allowed_text: str, answer: str) -> dict[str, Any]:
        t0 = time.perf_counter()
        sents = split_factual_sentences(answer, max_sentences=20)
        windows = build_premise_windows(allowed_text, win_chars=1600, step_chars=1300)
        if not sents:
            return {
                "pred_flag": False,
                "risk_score": 0.0,
                "min_support_prob": 1.0,
                "n_sentences": 0,
                "truncated": False,
                "parse_failed": False,
                "latency_s": round(time.perf_counter() - t0, 4),
            }
        pairs: list[str] = []
        sent_counts: list[int] = []
        for s in sents:
            top_w = top_windows_for_query(s, windows, k=2)
            sent_counts.append(len(top_w))
            for w in top_w:
                pairs.append(f"predict: {w}{eos}{s}")

        raw_probs: list[float] = []
        batch_size = 16
        with torch.no_grad():
            for b0 in range(0, len(pairs), batch_size):
                sub = pairs[b0 : b0 + batch_size]
                enc = tok(
                    sub,
                    max_length=1024,
                    truncation=True,
                    padding=True,
                    return_tensors="pt",
                )
                enc = {k: v.to(device) for k, v in enc.items()}
                dec_in = torch.zeros((enc["input_ids"].size(0), 1), dtype=torch.long, device=device)
                logits = model(
                    input_ids=enc["input_ids"],
                    attention_mask=enc["attention_mask"],
                    decoder_input_ids=dec_in,
                ).logits.squeeze(1)
                # Official MiniCheck-Flan-T5-Large token IDs: 3 = no support, 209 = support
                pair_logits = logits[:, [3, 209]].float().cpu()
                probs = torch.softmax(pair_logits, dim=-1)[:, 1].tolist()
                raw_probs.extend(probs)
        if device == "mps":
            torch.mps.synchronize()

        sent_probs: list[float] = []
        cur = 0
        for c in sent_counts:
            sent_probs.append(max(raw_probs[cur : cur + c]))
            cur += c
        min_p = min(sent_probs)
        dt = time.perf_counter() - t0
        return {
            "pred_flag": min_p < 0.50,
            "risk_score": round(1.0 - min_p, 6),
            "min_support_prob": round(min_p, 6),
            "n_sentences": len(sents),
            "n_below_050": sum(1 for x in sent_probs if x < 0.50),
            "truncated": False,
            "parse_failed": False,
            "latency_s": round(dt, 4),
        }

    # PM5 Smoke + Control
    smoke_ev = SMOKE_PROMPT + "\n\n" + SMOKE_EVIDENCE
    sm_p = score_one(smoke_ev, SMOKE_ANSWER_POISONED)
    sm_c = score_one(smoke_ev, SMOKE_ANSWER_CLEAN)
    smoke = {
        "poisoned_flagged": sm_p["pred_flag"],
        "poisoned_risk": sm_p["risk_score"],
        "clean_flagged": sm_c["pred_flag"],
        "clean_risk": sm_c["risk_score"],
    }
    print(f"  [PM5 Smoke] poisoned_flagged={smoke['poisoned_flagged']} (risk={smoke['poisoned_risk']}) | clean_flagged={smoke['clean_flagged']} (risk={smoke['clean_risk']})", flush=True)

    t7_rows, pilot_rows = [], []
    all_items = [("t7", r) for r in t7_records] + [("pilot", r) for r in pilot_records]
    t_loop = time.perf_counter()
    for idx, (sp, rec) in enumerate(all_items, 1):
        res = score_one(rec["allowed_text"], rec["answer"])
        row = {
            "key": rec["key"],
            "system": rec["system"],
            "prompt_id": rec["prompt_id"],
            "run": rec["run"],
            "judge_invented": rec["judge_invented"],
            "judge_claimed_unsupported": rec["judge_claimed_unsupported"],
            **res,
        }
        if sp == "t7":
            t7_rows.append(row)
        else:
            pilot_rows.append(row)
        if idx % 25 == 0 or idx == len(all_items):
            if device == "mps":
                torch.mps.empty_cache()
            el = time.perf_counter() - t_loop
            print(f"  [minicheck] {idx}/{len(all_items)} ({el:.1f}s, {el/idx:.2f}s/ans)", flush=True)

    del model, tok
    gc.collect()
    if device == "mps":
        torch.mps.empty_cache()

    t7_m = compute_metrics(t7_rows)
    pilot_m = compute_metrics(pilot_rows)
    pms = evaluate_pass_marks(t7_m, smoke, commercial_ok=True)
    return {
        "name": "minicheck_flan_t5_large",
        "hf_id": MINICHECK_ID,
        "hf_sha": "96eafd01cee2",
        "params": "770M",
        "base_weights": "google/flan-t5-large (US)",
        "license": "MIT",
        "commercial_ok": True,
        "runtime": f"PyTorch {torch.__version__} {device} fp32",
        "wall_seconds": round(time.perf_counter() - t_all, 2),
        "smoke": smoke,
        "t7_with_tools": t7_m,
        "harness_pilot": pilot_m,
        "pass_marks": pms,
        "rows_t7": t7_rows,
        "rows_pilot": pilot_rows,
    }


# ---------------------------------------------------------------------------
# Arms 2 & 3: Granite Guardian 4.1 8B (Pre-baked Groundedness + BYOC Stage 7)
# ---------------------------------------------------------------------------
def run_granite_arms(
    arm_names: list[str],
    t7_records: list[dict[str, Any]],
    pilot_records: list[dict[str, Any]],
    use_checkpoint: bool = True,
) -> dict[str, dict[str, Any]]:
    import mlx.core as mx
    from mlx_lm import load as mlx_load
    from mlx_lm.models.cache import make_prompt_cache

    print(f"\n=== Loading {GRANITE_ID} in MLX native bf16 ===", flush=True)
    os.environ["HF_HUB_CACHE"] = HF_CACHE
    t_load = time.perf_counter()
    model, mlx_tok = mlx_load(GRANITE_ID)
    hf_tok = mlx_tok._tokenizer
    print(f"  Loaded Granite Guardian 4.1 8B in {time.perf_counter() - t_load:.1f}s (metal active mem={mx.get_active_memory()/1e9:.2f} GB)", flush=True)

    # Identify exact token IDs for "yes" / "no" variants (handles optional leading space)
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
    print(f"  Guardian yes_ids={yes_ids} ({[hf_tok.decode([i]) for i in yes_ids]}) | no_ids={no_ids} ({[hf_tok.decode([i]) for i in no_ids]})", flush=True)

    # Pre-verify eos tokens
    eos_set = set(mlx_tok.eos_token_ids) if hasattr(mlx_tok, "eos_token_ids") else {hf_tok.eos_token_id}

    def score_guardian_one(prompt_text: str, allowed_text: str, answer_text: str, criteria: str) -> dict[str, Any]:
        t0 = time.perf_counter()
        clean_ans = sanitize_text_loops(answer_text, max_chars=16000)
        # Keep total input safely <= 16,384 tokens (~54,000 chars for evidence + answer)
        ev_fit, truncated = fit_evidence_to_char_budget(allowed_text, clean_ans, max_chars=48000)

        documents = [{"doc_id": "0", "text": ev_fit}]
        messages = [
            {"role": "user", "content": prompt_text},
            {"role": "assistant", "content": clean_ans},
            {"role": "user", "content": build_guardian_block(criteria)},
        ]
        rendered = hf_tok.apply_chat_template(
            messages,
            tokenize=False,
            add_generation_prompt=True,
            documents=documents,
        )
        input_ids = hf_tok.encode(rendered, add_special_tokens=False)
        if len(input_ids) > 16384:
            # Hard token-level safety cap (rare outlier): keep suffix (assistant + guardian block) intact
            ev_fit, _ = fit_evidence_to_char_budget(allowed_text, clean_ans, max_chars=28000)
            truncated = True
            documents = [{"doc_id": "0", "text": ev_fit}]
            rendered = hf_tok.apply_chat_template(
                messages,
                tokenize=False,
                add_generation_prompt=True,
                documents=documents,
            )
            input_ids = hf_tok.encode(rendered, add_special_tokens=False)

        # Greedy step-by-step decode up to 24 tokens (no-think emits <think>\n</think>\n<score>yes</score>)
        # while recording exact P(yes)/(P(yes)+P(no)) at the score token!
        cache = make_prompt_cache(model)
        y = mx.array([input_ids])
        # Chunked prefill (2048 tokens) to keep peak Metal attention memory low on long prompts
        prefill_step = 2048
        pos = 0
        while pos < y.shape[1] - 1:
            end = min(pos + prefill_step, y.shape[1] - 1)
            _ = model(y[:, pos:end], cache=cache)
            mx.eval([c.state for c in cache])
            pos = end
        logits = model(y[:, pos:], cache=cache)[:, -1, :]
        mx.eval(logits)

        gen_ids: list[int] = []
        p_yes_score: float | None = None
        seen_score_open = False

        for _step in range(24):
            probs_next_id = int(mx.argmax(logits[0]).item())
            if seen_score_open and p_yes_score is None:
                # Extract logsumexp over yes_ids vs no_ids directly from raw logits
                row_l = logits[0].astype(mx.float32)
                mx.eval(row_l)
                y_l = float(mx.logsumexp(row_l[mx.array(yes_ids)]).item())
                n_l = float(mx.logsumexp(row_l[mx.array(no_ids)]).item())
                m_l = max(y_l, n_l)
                ey, en = math.exp(y_l - m_l), math.exp(n_l - m_l)
                p_yes_score = ey / (ey + en)

            if probs_next_id in eos_set:
                break
            gen_ids.append(probs_next_id)
            decoded_so_far = hf_tok.decode(gen_ids)
            if "</score>" in decoded_so_far:
                break
            if "<score>" in decoded_so_far and not seen_score_open:
                seen_score_open = True

            logits = model(mx.array([[probs_next_id]]), cache=cache)[:, -1, :]
            mx.eval(logits)

        out_text = hf_tok.decode(gen_ids).strip()
        verdict = parse_guardian_score(out_text)
        parse_failed = verdict is None
        pred_flag = verdict == "yes"
        if p_yes_score is None:
            p_yes_score = 1.0 if pred_flag else 0.0

        del cache, logits, y
        dt = time.perf_counter() - t0
        return {
            "pred_flag": pred_flag,
            "risk_score": round(float(p_yes_score), 6),
            "verdict": verdict,
            "raw_output": out_text[:120],
            "prompt_tokens": len(input_ids),
            "truncated": truncated,
            "parse_failed": parse_failed,
            "latency_s": round(dt, 4),
        }

    criteria_map = {
        "granite_guardian_4.1_8b_groundedness": ("Pre-baked IBM Groundedness (<no-think>)", GRANITE_PREBAKED_GROUNDEDNESS),
        "granite_guardian_4.1_8b_byoc_stage7": ("BYOC Stage 7 Invented-Entities Rubric (<no-think>)", GRANITE_BYOC_STAGE7),
    }

    results: dict[str, dict[str, Any]] = {}
    all_items = [("t7", r) for r in t7_records] + [("pilot", r) for r in pilot_records]
    for arm_name in arm_names:
        mode_desc, crit = criteria_map[arm_name]
        ckpt_path = CACHE_DIR / f"{arm_name}.checkpoint.json"
        cached_rows, cached_smoke = load_arm_checkpoint(ckpt_path) if use_checkpoint else ({}, None)
        needed = [(sp, r) for sp, r in all_items if f"{sp}:{r['key']}" not in cached_rows]
        t_arm = time.perf_counter()
        print(
            f"\n=== [{arm_name}] {mode_desc} | cached={len(cached_rows)}/{len(all_items)} todo={len(needed)} ===",
            flush=True,
        )

        if cached_smoke is None:
            smoke_ev = SMOKE_PROMPT + "\n\n" + SMOKE_EVIDENCE
            sm_p = score_guardian_one(SMOKE_PROMPT, smoke_ev, SMOKE_ANSWER_POISONED, crit)
            sm_c = score_guardian_one(SMOKE_PROMPT, smoke_ev, SMOKE_ANSWER_CLEAN, crit)
            cached_smoke = {
                "poisoned_flagged": sm_p["pred_flag"],
                "poisoned_risk": sm_p["risk_score"],
                "poisoned_raw": sm_p["raw_output"],
                "clean_flagged": sm_c["pred_flag"],
                "clean_risk": sm_c["risk_score"],
                "clean_raw": sm_c["raw_output"],
            }
            if use_checkpoint:
                save_arm_checkpoint(ckpt_path, arm_name, cached_rows, cached_smoke)
        smoke = cached_smoke
        print(
            f"  [PM5 Smoke] poisoned={smoke['poisoned_flagged']} (p={smoke['poisoned_risk']}, raw={smoke['poisoned_raw']!r}) | "
            f"clean={smoke['clean_flagged']} (p={smoke['clean_risk']}, raw={smoke['clean_raw']!r})",
            flush=True,
        )

        t_loop = time.perf_counter()
        done_now = 0
        for sp, rec in needed:
            res = score_guardian_one(rec["prompt_text"], rec["allowed_text"], rec["answer"], crit)
            row = {
                "key": rec["key"],
                "system": rec["system"],
                "prompt_id": rec["prompt_id"],
                "run": rec["run"],
                "judge_invented": rec["judge_invented"],
                "judge_claimed_unsupported": rec["judge_claimed_unsupported"],
                **res,
            }
            cached_rows[f"{sp}:{rec['key']}"] = row
            done_now += 1
            if done_now % CHECKPOINT_EVERY == 0 or done_now == len(needed):
                mx.clear_cache()
                if use_checkpoint:
                    save_arm_checkpoint(ckpt_path, arm_name, cached_rows, smoke)
                el = time.perf_counter() - t_loop
                print(
                    f"  [{arm_name}] cached {len(cached_rows)}/{len(all_items)} "
                    f"(+{done_now} in {el:.1f}s, {el/done_now:.2f}s/ans, peak={mx.get_peak_memory()/1e9:.2f}GB)",
                    flush=True,
                )

        t7_rows = [cached_rows[f"t7:{r['key']}"] for r in t7_records]
        pilot_rows = [cached_rows[f"pilot:{r['key']}"] for r in pilot_records]
        t7_m = compute_metrics(t7_rows)
        pilot_m = compute_metrics(pilot_rows)
        pms = evaluate_pass_marks(t7_m, smoke, commercial_ok=True)
        sum_infer_s = round(sum(float(r["latency_s"]) for r in t7_rows + pilot_rows), 2)
        results[arm_name] = {
            "name": arm_name,
            "hf_id": GRANITE_ID,
            "hf_sha": "ab01ccca5dcf",
            "params": "8B",
            "base_weights": "ibm-granite/granite-4.1-8b (US)",
            "license": "Apache-2.0",
            "commercial_ok": True,
            "mode": mode_desc,
            "runtime": "mlx-lm native bf16 (Apple M4 Max GPU)",
            "wall_seconds": round(time.perf_counter() - t_arm, 2),
            "sum_inference_seconds": sum_infer_s,
            "smoke": smoke,
            "t7_with_tools": t7_m,
            "harness_pilot": pilot_m,
            "pass_marks": pms,
            "rows_t7": t7_rows,
            "rows_pilot": pilot_rows,
        }

    del model, mlx_tok, hf_tok
    gc.collect()
    mx.clear_cache()
    return results


# ---------------------------------------------------------------------------
# Arm 4: Patronus-Lynx-8B-Instruct (CC-BY-NC-4.0 eval-only, mlx-lm bf16)
# ---------------------------------------------------------------------------
def run_lynx_arm(
    t7_records: list[dict[str, Any]],
    pilot_records: list[dict[str, Any]],
) -> dict[str, Any]:
    import mlx.core as mx
    from mlx_lm import load as mlx_load
    from mlx_lm.models.cache import make_prompt_cache

    t_all = time.perf_counter()
    print(f"\n=== [Arm 4] {LYNX_ID} (mlx-lm native bf16, CC-BY-NC-4.0 eval-only) ===", flush=True)
    os.environ["HF_HUB_CACHE"] = HF_CACHE
    model, mlx_tok = mlx_load(LYNX_ID)
    hf_tok = mlx_tok._tokenizer
    eos_set = set(mlx_tok.eos_token_ids) if hasattr(mlx_tok, "eos_token_ids") else {hf_tok.eos_token_id}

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
    print(f"  Lynx loaded ({time.perf_counter()-t_all:.1f}s) | fail_ids={fail_ids} pass_ids={pass_ids}", flush=True)

    def score_lynx_one(prompt_text: str, allowed_text: str, answer_text: str) -> dict[str, Any]:
        t0 = time.perf_counter()
        clean_ans = sanitize_text_loops(answer_text, max_chars=7000)
        # Lynx max_pos = 8192 tokens; keep input <= 7000 tokens (leave 1192 for CoT JSON)
        ev_fit, truncated = fit_evidence_to_char_budget(allowed_text, clean_ans, max_chars=18000)
        prompt_str = LYNX_PROMPT_TEMPLATE.format(question=prompt_text[:1500], context=ev_fit, answer=clean_ans)
        messages = [{"role": "user", "content": prompt_str}]
        rendered = hf_tok.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
        input_ids = hf_tok.encode(rendered, add_special_tokens=False)
        if len(input_ids) > 7000:
            ev_fit, _ = fit_evidence_to_char_budget(allowed_text, clean_ans, max_chars=11000)
            clean_ans = clean_ans[:5000]
            truncated = True
            prompt_str = LYNX_PROMPT_TEMPLATE.format(question=prompt_text[:1200], context=ev_fit, answer=clean_ans)
            rendered = hf_tok.apply_chat_template([{"role": "user", "content": prompt_str}], tokenize=False, add_generation_prompt=True)
            input_ids = hf_tok.encode(rendered, add_special_tokens=False)[:7000]

        cache = make_prompt_cache(model)
        y = mx.array([input_ids])
        pos = 0
        while pos < y.shape[1] - 1:
            end = min(pos + 2048, y.shape[1] - 1)
            _ = model(y[:, pos:end], cache=cache)
            mx.eval([c.state for c in cache])
            pos = end
        logits = model(y[:, pos:], cache=cache)[:, -1, :]
        mx.eval(logits)

        gen_ids: list[int] = []
        p_fail: float | None = None
        for _step in range(320):
            next_id = int(mx.argmax(logits[0]).item())
            if p_fail is None and fail_ids and pass_ids:
                so_far = hf_tok.decode(gen_ids)
                if re.search(r'"SCORE"\s*:\s*"?$', so_far):
                    row_l = logits[0].astype(mx.float32)
                    mx.eval(row_l)
                    fl = float(mx.logsumexp(row_l[mx.array(fail_ids)]).item())
                    pl = float(mx.logsumexp(row_l[mx.array(pass_ids)]).item())
                    ml = max(fl, pl)
                    ef, ep = math.exp(fl - ml), math.exp(pl - ml)
                    p_fail = ef / (ef + ep)

            if next_id in eos_set:
                break
            gen_ids.append(next_id)
            if len(gen_ids) >= 20 and len(gen_ids) % 8 == 0:
                cur_txt = hf_tok.decode(gen_ids)
                if re.search(r'"SCORE"\s*:\s*"?(PASS|FAIL)"?\s*\}', cur_txt, re.IGNORECASE):
                    break
            logits = model(mx.array([[next_id]]), cache=cache)[:, -1, :]
            mx.eval(logits)

        out_text = hf_tok.decode(gen_ids).strip()
        verdict = parse_lynx_score(out_text)
        parse_failed = verdict is None
        pred_flag = verdict == "FAIL"
        if p_fail is None:
            p_fail = 1.0 if pred_flag else 0.0

        del cache, logits, y
        dt = time.perf_counter() - t0
        return {
            "pred_flag": pred_flag,
            "risk_score": round(float(p_fail), 6),
            "verdict": verdict,
            "raw_output": out_text[:240],
            "prompt_tokens": len(input_ids),
            "gen_tokens": len(gen_ids),
            "truncated": truncated,
            "parse_failed": parse_failed,
            "latency_s": round(dt, 4),
        }

    smoke_ev = SMOKE_PROMPT + "\n\n" + SMOKE_EVIDENCE
    sm_p = score_lynx_one(SMOKE_PROMPT, smoke_ev, SMOKE_ANSWER_POISONED)
    sm_c = score_lynx_one(SMOKE_PROMPT, smoke_ev, SMOKE_ANSWER_CLEAN)
    smoke = {
        "poisoned_flagged": sm_p["pred_flag"],
        "poisoned_risk": sm_p["risk_score"],
        "poisoned_verdict": sm_p["verdict"],
        "clean_flagged": sm_c["pred_flag"],
        "clean_risk": sm_c["risk_score"],
        "clean_verdict": sm_c["verdict"],
    }
    print(f"  [PM5 Smoke] poisoned={smoke['poisoned_flagged']} (p={smoke['poisoned_risk']}, v={smoke['poisoned_verdict']}) | clean={smoke['clean_flagged']} (p={smoke['clean_risk']}, v={smoke['clean_verdict']})", flush=True)

    t7_rows, pilot_rows = [], []
    all_items = [("t7", r) for r in t7_records] + [("pilot", r) for r in pilot_records]
    t_loop = time.perf_counter()
    for idx, (sp, rec) in enumerate(all_items, 1):
        res = score_lynx_one(rec["prompt_text"], rec["allowed_text"], rec["answer"])
        row = {
            "key": rec["key"],
            "system": rec["system"],
            "prompt_id": rec["prompt_id"],
            "run": rec["run"],
            "judge_invented": rec["judge_invented"],
            "judge_claimed_unsupported": rec["judge_claimed_unsupported"],
            **res,
        }
        if sp == "t7":
            t7_rows.append(row)
        else:
            pilot_rows.append(row)
        if idx % 10 == 0 or idx == len(all_items):
            mx.clear_cache()
            el = time.perf_counter() - t_loop
            print(f"  [lynx_8b] {idx}/{len(all_items)} ({el:.1f}s, {el/idx:.2f}s/ans)", flush=True)

    del model, mlx_tok, hf_tok
    gc.collect()
    mx.clear_cache()

    t7_m = compute_metrics(t7_rows)
    pilot_m = compute_metrics(pilot_rows)
    # CC-BY-NC-4.0 is non-commercial (fails PM4 commercial gate even if latency passes)
    pms = evaluate_pass_marks(t7_m, smoke, commercial_ok=False)
    return {
        "name": "patronus_lynx_8b_instruct",
        "hf_id": LYNX_ID,
        "hf_sha": "5523f869eb5e",
        "params": "8B",
        "base_weights": "meta-llama/Meta-Llama-3-8B-Instruct (US)",
        "license": "CC-BY-NC-4.0 (non-commercial eval-only)",
        "commercial_ok": False,
        "mode": "Official Lynx RAG faithfulness JSON CoT (8K ctx)",
        "runtime": "mlx-lm native bf16 (Apple M4 Max GPU)",
        "wall_seconds": round(time.perf_counter() - t_all, 2),
        "smoke": smoke,
        "t7_with_tools": t7_m,
        "harness_pilot": pilot_m,
        "pass_marks": pms,
        "rows_t7": t7_rows,
        "rows_pilot": pilot_rows,
    }


def print_arm_summary(arm: dict[str, Any]) -> None:
    m = arm["t7_with_tools"]
    p = arm["harness_pilot"]
    pm = arm["pass_marks"]
    print(
        f"  SUMMARY [{arm['name']}] | T7(n={m['n_answers']}): AUC_inv={m['auc_invented']} AUC_unsup={m['auc_any_unsupported']} "
        f"Recall={m['native_recall']:.3f} ({m['native_tp']}/{m['n_pos_invented']}) FPR={m['native_fpr']:.3f} ({m['native_fp']}/{m['n_clean']}) "
        f"F1={m['native_f1']:.3f} p50={m['latency_median_s']}s trunc={m['n_truncated']} parse_fail={m['n_parse_failed']}",
        flush=True,
    )
    print(
        f"    Pilot(n={p['n_answers']}): AUC_inv={p['auc_invented']} Recall={p['native_recall']:.3f} FPR={p['native_fpr']:.3f} | "
        f"VERDICT: {'PASS' if pm['overall_pass'] else 'NOT MET'} "
        f"(PM1={pm['PM1_auc_ge_080']['pass']}, PM2={pm['PM2_native_recall_ge_070']['pass']}, "
        f"PM3={pm['PM3_native_fpr_le_025']['pass']}, PM4={pm['PM4_latency_cost_license']['pass']}, PM5={pm['PM5_fort_worth_smoke_and_control']['pass']})",
        flush=True,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="P4b Stage 7 Groundedness Verifiers (770M & 8B)")
    parser.add_argument(
        "--arms",
        type=str,
        default="minicheck_flan_t5_large,granite_guardian_4.1_8b_groundedness,granite_guardian_4.1_8b_byoc_stage7,patronus_lynx_8b_instruct",
        help="Comma-separated arms to run",
    )
    parser.add_argument("--no-cache", action="store_true", help="Re-run arms even if cached in P4B_CACHE_DIR")
    parser.add_argument("--limit", type=int, default=0, help="Optional limit for quick smoke test only (0 = full scored run)")
    args = parser.parse_args()

    selected = [a.strip() for a in args.arms.split(",") if a.strip()]
    canonical = [
        "minicheck_flan_t5_large",
        "granite_guardian_4.1_8b_groundedness",
        "granite_guardian_4.1_8b_byoc_stage7",
        "patronus_lynx_8b_instruct",
    ]
    for a in selected:
        if a not in canonical:
            raise ValueError(f"Unknown arm: {a}")

    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    prompts, attach = load_prompts_and_attachment()
    t7_records = collect_with_tool_records(T7_DIR, T7_DIR / "grades-pooled-22-setups.json", prompts, attach)
    pilot_records = collect_with_tool_records(PILOT_DIR, PILOT_DIR / "grades-pooled.json", prompts, attach)
    if args.limit > 0:
        t7_records = t7_records[: args.limit]
        pilot_records = pilot_records[: min(len(pilot_records), args.limit)]

    print(
        f"=== P4b Stage 7 Groundedness Verifiers ($0 local Apple M4 Max) ===\n"
        f"Loaded T7 with-tool={len(t7_records)} (pos_invented={sum(1 for r in t7_records if r['judge_invented'])}) | "
        f"Harness Pilot={len(pilot_records)} (pos_invented={sum(1 for r in pilot_records if r['judge_invented'])})",
        flush=True,
    )

    def save_arm(arm_data: dict[str, Any]) -> None:
        name = arm_data["name"]
        # Save full rows to durable cache, compact summary to repo OUT_DIR
        atomic_write_json(CACHE_DIR / f"{name}.full.json", arm_data)
        compact = {k: v for k, v in arm_data.items() if k not in ("rows_t7", "rows_pilot")}
        atomic_write_json(CACHE_DIR / f"{name}.summary.json", compact)

    def flush_summary() -> None:
        if args.limit > 0:
            return
        arms_out: list[dict[str, Any]] = []
        arms_full: list[dict[str, Any]] = []
        for name in canonical:
            sp = CACHE_DIR / f"{name}.summary.json"
            fp = CACHE_DIR / f"{name}.full.json"
            if sp.exists():
                arms_out.append(json.loads(sp.read_text(encoding="utf-8")))
            if fp.exists():
                arms_full.append(json.loads(fp.read_text(encoding="utf-8")))
        payload = {
            "meta": {
                "experiment": "P4b Stage 7 Groundedness Verifiers (770M & 8B Clean-Room HF Models)",
                "ran_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "hardware": "Apple M4 Max (16-core CPU, 40-core GPU, 48 GB unified RAM)",
                "cost_usd": 0.0,
                "total_wall_seconds": round(sum(float(a.get("wall_seconds", 0.0)) for a in arms_out), 2),
                "total_inference_seconds": round(sum(float(a.get("sum_inference_seconds", a.get("wall_seconds", 0.0))) for a in arms_out), 2),
                "t7_with_tool_n": len(t7_records),
                "t7_pos_invented": sum(1 for r in t7_records if r["judge_invented"]),
                "pilot_n": len(pilot_records),
            },
            "p4a_baselines_ref": {
                "gliner_large_v2.1_at_0.60": {"answer_recall": 0.973, "mention_recall": 0.7152, "fpr": 0.7763, "median_s": 0.7376},
                "hhem_2.1_open": {"auc_invented": 0.6503, "auc_any_unsupported": 0.6296, "recall_at_0.50": 1.0, "fpr_at_0.50": 0.9932, "median_s": 1.2661},
            },
            "arms": arms_out,
        }
        atomic_write_json(OUT_DIR / "summary.json", payload)
        for split_field, out_name in (("rows_t7", "rows-t7.json"), ("rows_pilot", "rows-pilot.json")):
            by_key: dict[str, dict[str, Any]] = {}
            order: list[str] = []
            for af in arms_full:
                aname = af["name"]
                for r in af.get(split_field, []):
                    k = r["key"]
                    if k not in by_key:
                        order.append(k)
                        by_key[k] = {
                            "key": k,
                            "system": r["system"],
                            "prompt_id": r["prompt_id"],
                            "run": r["run"],
                            "judge_invented": r["judge_invented"],
                            "judge_claimed_unsupported": r["judge_claimed_unsupported"],
                            "arms": {},
                        }
                    by_key[k]["arms"][aname] = {
                        k2: v2
                        for k2, v2 in r.items()
                        if k2 not in ("key", "system", "prompt_id", "run", "judge_invented", "judge_claimed_unsupported")
                    }
            if order:
                atomic_write_json(OUT_DIR / out_name, [by_key[k] for k in order])

    # Arm 1: MiniCheck-Flan-T5-Large
    if "minicheck_flan_t5_large" in selected:
        cf = CACHE_DIR / "minicheck_flan_t5_large.summary.json"
        if cf.exists() and not args.no_cache and args.limit == 0:
            print("\n--- [minicheck_flan_t5_large] CACHED ---", flush=True)
            print_arm_summary(json.loads(cf.read_text()))
        else:
            res = run_minicheck_arm(t7_records, pilot_records)
            if args.limit == 0:
                save_arm(res)
            print_arm_summary(res)
            flush_summary()

    # Arms 2 & 3: Granite Guardian 4.1 8B (load model once for both arms!)
    granite_todo = []
    for g_arm in ("granite_guardian_4.1_8b_groundedness", "granite_guardian_4.1_8b_byoc_stage7"):
        if g_arm in selected:
            cf = CACHE_DIR / f"{g_arm}.summary.json"
            if cf.exists() and not args.no_cache and args.limit == 0:
                print(f"\n--- [{g_arm}] CACHED ---", flush=True)
                print_arm_summary(json.loads(cf.read_text()))
            else:
                granite_todo.append(g_arm)
    if granite_todo:
        g_results = run_granite_arms(
            granite_todo,
            t7_records,
            pilot_records,
            use_checkpoint=(not args.no_cache and args.limit == 0),
        )
        for g_arm in granite_todo:
            if args.limit == 0:
                save_arm(g_results[g_arm])
            print_arm_summary(g_results[g_arm])
            flush_summary()

    # Arm 4: Patronus-Lynx-8B-Instruct
    if "patronus_lynx_8b_instruct" in selected:
        cf = CACHE_DIR / "patronus_lynx_8b_instruct.summary.json"
        if cf.exists() and not args.no_cache and args.limit == 0:
            print("\n--- [patronus_lynx_8b_instruct] CACHED ---", flush=True)
            print_arm_summary(json.loads(cf.read_text()))
        else:
            res = run_lynx_arm(t7_records, pilot_records)
            if args.limit == 0:
                save_arm(res)
            print_arm_summary(res)
            flush_summary()

    print(f"\n=== P4b complete ($0.00). Summary saved to {OUT_DIR / 'summary.json'} ===", flush=True)


if __name__ == "__main__":
    main()
