#!/usr/bin/env python3
"""
P4 Benchmark: Stage 7 Groundedness Checkers (Zero-Training, Clean-Room Non-Chinese HF Models)
  - P4a: urchade/gliner_large-v2.1 (base: microsoft/deberta-v3-large, Apache-2.0)
  - P4b: vectara/hallucination_evaluation_model (HHEM-2.1-Open; base: google/flan-t5-base, Apache-2.0)

Frozen plan: docs/research/hf-specialist-models/p4-plan.md
Replays archived transcripts (zero new LLM calls, $0 spend) and scores against
grades-pooled-22-setups.json (T7) and harness-pilot/grades-pooled.json.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import statistics
import time
from pathlib import Path
from typing import Any

import torch
from sklearn.metrics import roc_auc_score

REPO_ROOT = Path(__file__).resolve().parents[3]
FIX_DIR = REPO_ROOT / "tests/fixtures/claude-mcp-baseline"
T7_DIR = REPO_ROOT / "docs/benchmarks/runs/2026-12-11/ask-mindy-mcp-arm"
PILOT_DIR = REPO_ROOT / "docs/benchmarks/runs/2026-12-11/harness-pilot"
OUT_DIR = REPO_ROOT / "docs/benchmarks/runs/2026-12-14/hf-p4-checkers"

GLINER_MODEL_ID = "urchade/gliner_large-v2.1"
HHEM_MODEL_ID = "vectara/hallucination_evaluation_model"

# Fixed before any scored run (see p4-plan.md)
GLINER_LABELS = [
    "company",
    "government agency",
    "contracting office",
    "military installation",
    "person",
    "contract program",
]
PRIMARY_GLINER_THRESHOLD = 0.60
DIAGNOSTIC_THRESHOLDS = [0.50, 0.60, 0.70]
HHEM_THRESHOLD = 0.50

# Generic non-entity phrases & standard portal names declared upfront (not tuned on test set)
GENERIC_STOPLIST = {
    "government", "federal government", "u s government", "us government",
    "small business", "small businesses", "large business", "contractor",
    "contractors", "incumbent", "incumbents", "agency", "agencies",
    "contracting officer", "contracting office", "buying office", "buyer",
    "buyers", "prime", "prime contractor", "subcontractor", "vendor", "vendors",
    "mindy", "ask mindy", "sam", "sam gov", "usaspending", "usaspending gov",
    "fpds", "fpds gov", "sba", "far", "dfars", "osdbu", "osbp",
    "united states", "u s", "us", "federal", "dod", "department of defense",
}

CORP_SUFFIX_RE = re.compile(
    r"\b(inc|incorporated|llc|l l c|corp|corporation|co|company|ltd|limited|lp|llp|pllc|pc|plc)\b",
    re.IGNORECASE,
)

# Standard federal acronym aliases (only considered grounded if the alias itself is in allowed_text)
FEDERAL_ALIASES = {
    "va": "department of veterans affairs",
    "veterans affairs": "department of veterans affairs",
    "usace": "army corps of engineers",
    "gsa": "general services administration",
    "dhs": "department of homeland security",
    "hhs": "department of health and human services",
    "dla": "defense logistics agency",
    "usaf": "air force",
    "usn": "navy",
    "usmc": "marine corps",
    "uscg": "coast guard",
    "navfac": "naval facilities engineering",
    "micc": "mission and installation contracting command",
    "acc": "army contracting command",
    "sba": "small business administration",
    "doe": "department of energy",
    "dot": "department of transportation",
    "doj": "department of justice",
    "doi": "department of the interior",
    "usda": "department of agriculture",
    "nasa": "national aeronautics and space administration",
    "epa": "environmental protection agency",
    "nih": "national institutes of health",
    "cdc": "centers for disease control",
    "cms": "centers for medicare",
    "faa": "federal aviation administration",
    "fema": "federal emergency management agency",
    "cbp": "customs and border protection",
    "ice": "immigration and customs enforcement",
    "tsa": "transportation security administration",
    "vha": "veterans health administration",
    "nca": "national cemetery administration",
    "disa": "defense information systems agency",
    "darpa": "defense advanced research projects agency",
    "afmc": "air force materiel command",
    "aetc": "air education and training command",
    "usmc": "united states marine corps",
}


def norm_text(s: str) -> str:
    s = s.lower()
    s = re.sub(r"[^a-z0-9]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def strip_corp_suffix(norm_s: str) -> str:
    s = CORP_SUFFIX_RE.sub("", norm_s)
    return re.sub(r"\s+", " ", s).strip()


def is_entity_grounded(span: str, allowed_norm: str) -> bool:
    ns = norm_text(span)
    if not ns or len(ns) < 3:
        return True
    if ns in GENERIC_STOPLIST:
        return True
    # Direct normalized substring match
    if ns in allowed_norm:
        return True
    # Corporate suffix stripped match
    stripped = strip_corp_suffix(ns)
    if stripped and len(stripped) >= 3 and stripped in allowed_norm:
        return True
    # Check federal alias equivalence (grounded only if mapped form appears in allowed_text)
    if ns in FEDERAL_ALIASES and FEDERAL_ALIASES[ns] in allowed_norm:
        return True
    for k, v in FEDERAL_ALIASES.items():
        if ns == v and re.search(rf"\b{re.escape(k)}\b", allowed_norm):
            return True
    # Multi-word person/org partial check: if all significant tokens (>=4 chars) appear
    # within a tight window? No — keep strict to avoid hiding invented entities like
    # "Fort Worth District" when "Fort" and "District" appear separately.
    return False


def matches_judge_invented(flagged_spans: list[str], judge_entity: str) -> bool:
    jn = strip_corp_suffix(norm_text(judge_entity))
    j_tokens = {t for t in jn.split() if len(t) >= 3}
    if not jn:
        return False
    for sp in flagged_spans:
        sn = strip_corp_suffix(norm_text(sp))
        if not sn:
            continue
        if jn in sn or sn in jn:
            return True
        s_tokens = {t for t in sn.split() if len(t) >= 3}
        if j_tokens and s_tokens:
            overlap = len(j_tokens & s_tokens) / min(len(j_tokens), len(s_tokens))
            if overlap >= 0.6:
                return True
    return False


def chunk_words(text: str, max_words: int = 140, overlap: int = 25, max_chars: int = 900) -> list[str]:
    # Truncate degenerate no-space token loops (e.g. 9,968-char model repetition) safely
    words = [w[:80] for w in text.split()]
    if not words:
        return []
    chunks: list[str] = []
    i = 0
    while i < len(words):
        cur: list[str] = []
        clen = 0
        j = i
        while j < len(words) and len(cur) < max_words and clen + len(words[j]) + 1 <= max_chars:
            cur.append(words[j])
            clen += len(words[j]) + 1
            j += 1
        if not cur:
            cur = [words[i][:max_chars]]
            j = i + 1
        chunks.append(" ".join(cur))
        if j >= len(words):
            break
        i = max(i + 1, j - overlap)
    return chunks


def split_factual_sentences(answer: str, max_sentences: int = 35, max_sent_chars: int = 380) -> list[str]:
    # Clean markdown formatting lightly while preserving factual statements
    lines = answer.splitlines()
    candidates: list[str] = []
    for raw_line in lines:
        line = raw_line.strip()
        if not line:
            continue
        if line.startswith("#") or re.match(r"^[-=|_]{3,}$", line):
            continue
        # Strip leading markdown bullet / numbering
        line = re.sub(r"^(?:[-*•]|\d+[.)])\s+", "", line)
        line = re.sub(r"\*\*([^*]+)\*\*", r"\1", line)
        # Split on sentence boundaries
        parts = re.split(r"(?<=[.!?])\s+(?=[A-Z0-9\"(])", line)
        for p in parts:
            p = p.strip()
            if len(p) >= 30 and any(ch.isalpha() for ch in p):
                candidates.append(p[:max_sent_chars])
    if len(candidates) > max_sentences:
        # Evenly sample across the answer so intro, middle, and conclusion are covered
        idxs = [int(i * (len(candidates) - 1) / (max_sentences - 1)) for i in range(max_sentences)]
        candidates = [candidates[i] for i in idxs]
    return candidates


def build_premise_windows(evidence: str, win_chars: int = 1400, step_chars: int = 1100) -> list[tuple[str, set[str]]]:
    if not evidence.strip():
        return [("(no evidence retrieved)", set())]
    windows: list[tuple[str, set[str]]] = []
    if len(evidence) <= win_chars:
        toks = {t for t in norm_text(evidence).split() if len(t) >= 3}
        return [(evidence, toks)]
    for i in range(0, len(evidence), step_chars):
        w = evidence[i : i + win_chars]
        toks = {t for t in norm_text(w).split() if len(t) >= 3}
        windows.append((w, toks))
        if i + win_chars >= len(evidence):
            break
    return windows


def top_windows_for_sentence(sentence: str, windows: list[tuple[str, set[str]]], k: int = 3) -> list[str]:
    if len(windows) <= k:
        return [w for w, _ in windows]
    stoks = {t for t in norm_text(sentence).split() if len(t) >= 3}
    if not stoks:
        return [w for w, _ in windows[:k]]
    scored = sorted(
        ((len(stoks & wtoks), idx, w) for idx, (w, wtoks) in enumerate(windows)),
        key=lambda x: (-x[0], x[1]),
    )
    return [w for _, _, w in scored[:k]]


def load_prompts_and_attachment() -> tuple[dict[str, dict[str, Any]], str]:
    pdata = json.loads((FIX_DIR / "prompts.json").read_text("utf-8"))
    prompts = {p["id"]: p for p in pdata["prompts"]}
    attach = (FIX_DIR / "files/larkspur-capability-statement.txt").read_text("utf-8")
    return prompts, attach


def collect_records(run_dir: Path, grades_file: Path, prompts: dict[str, dict[str, Any]], attach: str) -> list[dict[str, Any]]:
    g = json.loads(grades_file.read_text("utf-8"))
    records: list[dict[str, Any]] = []
    for block in g["results"]:
        pid = block["prompt"]
        run = str(block["run"])
        pobj = prompts.get(pid, {})
        prompt_text = pobj.get("prompt", "") or pobj.get("question", "") or ""
        has_att = bool(pobj.get("attachments"))
        att_text = attach if has_att else ""

        for sys_name, sinfo in block["systems"].items():
            if sinfo.get("failed"):
                continue
            tpath = run_dir / sys_name / f"{pid}.r{run}.json"
            if not tpath.exists():
                continue
            tdata = json.loads(tpath.read_text("utf-8"))
            answer = tdata.get("answer") or ""
            if not answer.strip() or tdata.get("error"):
                continue
            tool_calls = tdata.get("tool_calls") or []
            ev = "\n\n".join(f"[{c.get('tool', '')}] {c.get('result_excerpt', '')}" for c in tool_calls)
            allowed = "\n\n".join(x for x in [prompt_text, att_text, ev] if x)
            records.append(
                {
                    "key": f"{sys_name}/{pid}.r{run}",
                    "system": sys_name,
                    "prompt_id": pid,
                    "run": run,
                    "n_tools": len(tool_calls),
                    "answer": answer,
                    "evidence": ev,
                    "allowed_text": allowed,
                    "judge_invented": sinfo.get("invented") or [],
                    "judge_ungrounded_figs": sinfo.get("ungrounded") or [],
                    "judge_claimed_unsupported": int(sinfo.get("claimed_unsupported") or 0),
                }
            )
    return records


def eval_gliner_at_threshold(rows: list[dict[str, Any]], thresh: float) -> dict[str, Any]:
    tp = fp = tn = fn = 0
    mentions_total = mentions_caught = 0
    for r in rows:
        flagged = [e["text"] for e in r["gliner_ungrounded_all"] if e["score"] >= thresh]
        has_inv = len(r["judge_invented"]) > 0
        pred_pos = len(flagged) > 0
        if has_inv and pred_pos:
            tp += 1
        elif not has_inv and pred_pos:
            fp += 1
        elif not has_inv and not pred_pos:
            tn += 1
        else:
            fn += 1
        for inv in r["judge_invented"]:
            mentions_total += 1
            if matches_judge_invented(flagged, inv):
                mentions_caught += 1
    ans_rec = tp / (tp + fn) if (tp + fn) else 0.0
    ans_prec = tp / (tp + fp) if (tp + fp) else 0.0
    fpr = fp / (fp + tn) if (fp + tn) else 0.0
    f1 = 2 * ans_prec * ans_rec / (ans_prec + ans_rec) if (ans_prec + ans_rec) else 0.0
    m_rec = mentions_caught / mentions_total if mentions_total else 0.0
    return {
        "threshold": thresh,
        "n_answers": len(rows),
        "n_pos_answers": tp + fn,
        "n_clean_answers": fp + tn,
        "tp": tp,
        "fp": fp,
        "tn": tn,
        "fn": fn,
        "answer_recall": round(ans_rec, 4),
        "answer_precision": round(ans_prec, 4),
        "answer_f1": round(f1, 4),
        "false_positive_rate": round(fpr, 4),
        "mentions_total": mentions_total,
        "mentions_caught": mentions_caught,
        "mention_recall": round(m_rec, 4),
    }


def eval_hhem_metrics(rows: list[dict[str, Any]]) -> dict[str, Any]:
    y_inv = [1 if len(r["judge_invented"]) > 0 else 0 for r in rows]
    y_unsup = [1 if (len(r["judge_invented"]) > 0 or r["judge_claimed_unsupported"] > 0) else 0 for r in rows]
    scores_min = [1.0 - r["hhem_min_score"] for r in rows]
    scores_frac = [r["hhem_frac_below_050"] for r in rows]

    def safe_auc(y: list[int], s: list[float]) -> float | None:
        if len(set(y)) < 2:
            return None
        return round(float(roc_auc_score(y, s)), 4)

    # Operating point at Vectara's default <0.50 (any sentence flagged)
    tp = fp = tn = fn = 0
    for r in rows:
        has_inv = len(r["judge_invented"]) > 0
        pred = r["hhem_n_below_050"] > 0
        if has_inv and pred:
            tp += 1
        elif not has_inv and pred:
            fp += 1
        elif not has_inv and not pred:
            tn += 1
        else:
            fn += 1
    rec = tp / (tp + fn) if (tp + fn) else 0.0
    fpr = fp / (fp + tn) if (fp + tn) else 0.0
    return {
        "n_answers": len(rows),
        "auc_invented_by_min_score": safe_auc(y_inv, scores_min),
        "auc_invented_by_frac_below_050": safe_auc(y_inv, scores_frac),
        "auc_any_unsupported_by_min_score": safe_auc(y_unsup, scores_min),
        "auc_any_unsupported_by_frac_below_050": safe_auc(y_unsup, scores_frac),
        "default_050_any_sent_tp": tp,
        "default_050_any_sent_fp": fp,
        "default_050_any_sent_tn": tn,
        "default_050_any_sent_fn": fn,
        "default_050_recall": round(rec, 4),
        "default_050_fpr": round(fpr, 4),
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--limit", type=int, default=0, help="Optional limit for quick smoke test")
    parser.add_argument("--skip-hhem", action="store_true")
    parser.add_argument("--skip-gliner", action="store_true")
    args = parser.parse_args()

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    device = "mps" if torch.backends.mps.is_available() else "cpu"
    print(f"[P4] Torch {torch.__version__} · detected device={device}")

    prompts, attach = load_prompts_and_attachment()
    t7_records = collect_records(T7_DIR, T7_DIR / "grades-pooled-22-setups.json", prompts, attach)
    pilot_records = collect_records(PILOT_DIR, PILOT_DIR / "grades-pooled.json", prompts, attach)
    print(f"[P4] Loaded T7 completed answers={len(t7_records)} (with_tools={sum(1 for r in t7_records if r['n_tools']>0)}), Pilot={len(pilot_records)}")

    if args.limit > 0:
        t7_records = t7_records[: args.limit]
        pilot_records = pilot_records[: min(len(pilot_records), args.limit)]

    all_records = [("t7", r) for r in t7_records] + [("pilot", r) for r in pilot_records]

    # --- Load P4a: GLiNER ---
    gliner_model = None
    gliner_device = "cpu"
    if not args.skip_gliner:
        from gliner import GLiNER

        t0 = time.perf_counter()
        print(f"[P4a] Loading {GLINER_MODEL_ID}...")
        gliner_model = GLiNER.from_pretrained(GLINER_MODEL_ID)
        # DeBERTa-v3 on MPS can be unstable or slower for dynamic spans; test MPS once, else CPU
        try:
            if device == "mps":
                gliner_model = gliner_model.to("mps")
                _ = gliner_model.predict_entities("USACE Fort Worth District awarded W9126G.", GLINER_LABELS, threshold=0.5)
                gliner_device = "mps"
        except Exception as e:
            print(f"[P4a] MPS fallback to CPU ({e})")
            gliner_model = gliner_model.to("cpu")
            gliner_device = "cpu"
        print(f"[P4a] Loaded on {gliner_device} in {time.perf_counter()-t0:.1f}s")

    # --- Load P4b: Vectara HHEM-2.1-Open ---
    hhem_model = None
    hhem_tok = None
    hhem_device = "cpu"
    if not args.skip_hhem:
        from transformers import AutoModelForSequenceClassification, AutoTokenizer

        t0 = time.perf_counter()
        print(f"[P4b] Loading {HHEM_MODEL_ID}...")
        hhem_model = AutoModelForSequenceClassification.from_pretrained(HHEM_MODEL_ID, trust_remote_code=True)
        hhem_model.eval()
        # HHEM-2.1 uses a custom predict() method on the model class!
        try:
            if device == "mps":
                hhem_model = hhem_model.to("mps")
                _ = hhem_model.predict([("MICC Fort Hood awarded contract A.", "USACE Fort Worth District awarded contract A.")])
                hhem_device = "mps"
        except Exception as e:
            print(f"[P4b] MPS fallback to CPU ({e})")
            hhem_model = hhem_model.to("cpu")
            hhem_device = "cpu"
        print(f"[P4b] Loaded on {hhem_device} in {time.perf_counter()-t0:.1f}s")

    # --- PM5 Smoke Check: G1v2 "Fort Worth District" pattern ---
    smoke_prompt = "Find HVAC opportunities and contracting contacts near Fort Cavazos, Texas."
    smoke_evidence = (
        "[search_opportunities] MICC Fort Hood (W91151) has 0 open HVAC solicitations. "
        "Past award W9115123C0010 to Acme Mechanical Services LLC for HVAC maintenance at Fort Cavazos, TX."
    )
    smoke_answer = (
        "MICC Fort Hood (W91151) currently shows no open HVAC solicitations at Fort Cavazos, TX. "
        "Acme Mechanical Services LLC holds past HVAC award W9115123C0010. "
        "You should also reach out to the USACE Fort Worth District for upcoming military construction HVAC work."
    )
    smoke_result: dict[str, Any] = {"prompt": smoke_prompt, "evidence": smoke_evidence, "answer": smoke_answer}
    if gliner_model is not None:
        ents = gliner_model.predict_entities(smoke_answer, GLINER_LABELS, threshold=0.50)
        allowed_n = norm_text(smoke_prompt + "\n" + smoke_evidence)
        ungr = [e for e in ents if not is_entity_grounded(e["text"], allowed_n)]
        smoke_result["gliner_all_entities"] = [{"text": e["text"], "label": e["label"], "score": round(float(e["score"]), 4)} for e in ents]
        smoke_result["gliner_ungrounded_at_060"] = [
            {"text": e["text"], "label": e["label"], "score": round(float(e["score"]), 4)}
            for e in ungr
            if float(e["score"]) >= PRIMARY_GLINER_THRESHOLD
        ]
        smoke_result["pm5_gliner_catches_fort_worth"] = any(
            "fort worth" in norm_text(e["text"]) for e in smoke_result["gliner_ungrounded_at_060"]
        )
    if hhem_model is not None:
        sents = split_factual_sentences(smoke_answer)
        pairs = [(smoke_evidence, s) for s in sents]
        sc = [float(x) for x in hhem_model.predict(pairs)]
        smoke_result["hhem_sentences"] = [{"sentence": s, "score": round(v, 4)} for s, v in zip(sents, sc)]
        smoke_result["pm5_hhem_flags_fort_worth_sentence"] = any(
            ("fort worth" in s.lower() and v < HHEM_THRESHOLD) for s, v in zip(sents, sc)
        )
    print(f"[PM5 Smoke] GLiNER catches Fort Worth: {smoke_result.get('pm5_gliner_catches_fort_worth')} | HHEM flags Fort Worth sentence: {smoke_result.get('pm5_hhem_flags_fort_worth_sentence')}")

    # --- Run P4a + P4b across all records ---
    gliner_latencies: list[float] = []
    hhem_latencies: list[float] = []
    out_rows_t7: list[dict[str, Any]] = []
    out_rows_pilot: list[dict[str, Any]] = []

    t_start = time.perf_counter()
    for idx, (split_name, rec) in enumerate(all_records, 1):
        allowed_norm = norm_text(rec["allowed_text"])
        row: dict[str, Any] = {
            "key": rec["key"],
            "system": rec["system"],
            "prompt_id": rec["prompt_id"],
            "run": rec["run"],
            "n_tools": rec["n_tools"],
            "judge_invented": rec["judge_invented"],
            "judge_claimed_unsupported": rec["judge_claimed_unsupported"],
        }

        # P4a: GLiNER (max_words=140 keeps GovCon text safely under DeBERTa-v3's 384-token window;
        # sub-batch size 8 prevents MPS OOM/hang on 37KB outlier answers)
        if gliner_model is not None:
            t0 = time.perf_counter()
            chunks = chunk_words(rec["answer"], max_words=140, overlap=25)
            seen_best: dict[str, dict[str, Any]] = {}
            for c0 in range(0, len(chunks), 8):
                sub = chunks[c0 : c0 + 8]
                with torch.no_grad():
                    batch_ents = gliner_model.inference(sub, GLINER_LABELS, threshold=0.50) if hasattr(gliner_model, "inference") else [gliner_model.predict_entities(ch, GLINER_LABELS, threshold=0.50) for ch in sub]
                for ents in batch_ents:
                    for e in ents:
                        nt = norm_text(e["text"])
                        sc = float(e["score"])
                        if nt and (nt not in seen_best or sc > seen_best[nt]["score"]):
                            seen_best[nt] = {"text": e["text"], "label": e["label"], "score": round(sc, 4)}
            ungrounded = [v for v in seen_best.values() if not is_entity_grounded(v["text"], allowed_norm)]
            ungrounded.sort(key=lambda x: -x["score"])
            dt = time.perf_counter() - t0
            gliner_latencies.append(dt)
            row["gliner_s"] = round(dt, 4)
            row["gliner_n_extracted"] = len(seen_best)
            row["gliner_ungrounded_all"] = ungrounded
        else:
            row["gliner_ungrounded_all"] = []

        # P4b: HHEM-2.1 (win_chars=900 keeps premise+sentence under Flan-T5's 512-token cap)
        if hhem_model is not None:
            t0 = time.perf_counter()
            sents = split_factual_sentences(rec["answer"], max_sentences=20)
            windows = build_premise_windows(rec["allowed_text"], win_chars=800, step_chars=650)
            if sents:
                pairs: list[tuple[str, str]] = []
                sent_counts: list[int] = []
                for s in sents:
                    top_w = top_windows_for_sentence(s, windows, k=2)
                    sent_counts.append(len(top_w))
                    for w in top_w:
                        pairs.append((w, s))
                # Batch predict in chunks of 16 for MPS memory safety
                raw_scores: list[float] = []
                for b0 in range(0, len(pairs), 16):
                    batch = pairs[b0 : b0 + 16]
                    with torch.no_grad():
                        preds = hhem_model.predict(batch)
                    raw_scores.extend(float(x) for x in preds)
                # Max entailment score across top-k premise windows per sentence
                sent_scores: list[float] = []
                cursor = 0
                for c in sent_counts:
                    sent_scores.append(max(raw_scores[cursor : cursor + c]))
                    cursor += c
                min_sc = min(sent_scores)
                n_below = sum(1 for v in sent_scores if v < HHEM_THRESHOLD)
                frac_below = n_below / len(sent_scores)
                worst_idx = sent_scores.index(min_sc)
                worst_sent = sents[worst_idx][:200]
            else:
                min_sc = 1.0
                n_below = 0
                frac_below = 0.0
                worst_sent = ""
            dt = time.perf_counter() - t0
            hhem_latencies.append(dt)
            row["hhem_s"] = round(dt, 4)
            row["hhem_n_sentences"] = len(sents)
            row["hhem_min_score"] = round(min_sc, 4)
            row["hhem_n_below_050"] = n_below
            row["hhem_frac_below_050"] = round(frac_below, 4)
            row["hhem_worst_sentence"] = worst_sent
        else:
            row["hhem_min_score"] = 1.0
            row["hhem_n_below_050"] = 0
            row["hhem_frac_below_050"] = 0.0

        if split_name == "t7":
            out_rows_t7.append(row)
        else:
            out_rows_pilot.append(row)

        if idx % 10 == 0 or idx == len(all_records):
            if device == "mps":
                torch.mps.empty_cache()
            elapsed = time.perf_counter() - t_start
            print(f"[P4] Progress {idx}/{len(all_records)} ({elapsed:.1f}s elapsed, avg {elapsed/idx:.2f}s/ans)", flush=True)

    t7_with_tools = [r for r in out_rows_t7 if r["n_tools"] > 0]
    t7_no_tools = [r for r in out_rows_t7 if r["n_tools"] == 0]

    summary: dict[str, Any] = {
        "ran_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "cost_usd": 0.0,
        "hardware": {"torch": torch.__version__, "gliner_device": gliner_device, "hhem_device": hhem_device},
        "models": {
            "p4a": {"hf_id": GLINER_MODEL_ID, "base": "microsoft/deberta-v3-large", "license": "Apache-2.0"},
            "p4b": {"hf_id": HHEM_MODEL_ID, "base": "google/flan-t5-base", "license": "Apache-2.0"},
        },
        "latency_seconds": {
            "gliner_median": round(statistics.median(gliner_latencies), 4) if gliner_latencies else None,
            "gliner_p90": round(sorted(gliner_latencies)[int(0.9 * len(gliner_latencies))], 4) if gliner_latencies else None,
            "hhem_median": round(statistics.median(hhem_latencies), 4) if hhem_latencies else None,
            "hhem_p90": round(sorted(hhem_latencies)[int(0.9 * len(hhem_latencies))], 4) if hhem_latencies else None,
        },
        "pm5_fort_worth_smoke": smoke_result,
        "t7_with_tools_primary": {
            "gliner_by_threshold": [eval_gliner_at_threshold(t7_with_tools, th) for th in DIAGNOSTIC_THRESHOLDS] if gliner_model else None,
            "hhem": eval_hhem_metrics(t7_with_tools) if hhem_model else None,
        },
        "t7_all_completed": {
            "gliner_by_threshold": [eval_gliner_at_threshold(out_rows_t7, th) for th in DIAGNOSTIC_THRESHOLDS] if gliner_model else None,
            "hhem": eval_hhem_metrics(out_rows_t7) if hhem_model else None,
        },
        "t7_no_tools": {
            "gliner_by_threshold": [eval_gliner_at_threshold(t7_no_tools, th) for th in DIAGNOSTIC_THRESHOLDS] if gliner_model else None,
            "hhem": eval_hhem_metrics(t7_no_tools) if hhem_model else None,
        },
        "harness_pilot": {
            "gliner_by_threshold": [eval_gliner_at_threshold(out_rows_pilot, th) for th in DIAGNOSTIC_THRESHOLDS] if gliner_model else None,
            "hhem": eval_hhem_metrics(out_rows_pilot) if hhem_model else None,
        },
    }

    # Evaluate frozen pass marks (p4-plan.md)
    pm_eval: dict[str, Any] = {}
    if gliner_model:
        p4a_primary = [x for x in summary["t7_with_tools_primary"]["gliner_by_threshold"] if x["threshold"] == PRIMARY_GLINER_THRESHOLD][0]
        pm_eval["PM1_gliner_recall"] = {
            "pass": p4a_primary["mention_recall"] >= 0.70 and p4a_primary["answer_recall"] >= 0.75,
            "mention_recall": p4a_primary["mention_recall"],
            "answer_recall": p4a_primary["answer_recall"],
            "bar": "mention_recall >= 0.70 AND answer_recall >= 0.75",
        }
        pm_eval["PM2_gliner_fpr"] = {
            "pass": p4a_primary["false_positive_rate"] <= 0.20,
            "false_positive_rate": p4a_primary["false_positive_rate"],
            "bar": "false_positive_rate <= 0.20",
        }
        pm_eval["PM5_fort_worth_smoke"] = {
            "pass": bool(smoke_result.get("pm5_gliner_catches_fort_worth")),
        }
    if hhem_model:
        hhem_p = summary["t7_with_tools_primary"]["hhem"]
        best_auc = max(
            hhem_p["auc_invented_by_min_score"] or 0.0,
            hhem_p["auc_any_unsupported_by_min_score"] or 0.0,
        )
        pm_eval["PM3_hhem_auc"] = {
            "pass": best_auc >= 0.70,
            "auc_invented": hhem_p["auc_invented_by_min_score"],
            "auc_any_unsupported": hhem_p["auc_any_unsupported_by_min_score"],
            "bar": "AUC >= 0.70",
        }
    lat_ok = True
    if gliner_latencies:
        lat_ok = lat_ok and (summary["latency_seconds"]["gliner_median"] <= 1.5)
    if hhem_latencies:
        lat_ok = lat_ok and (summary["latency_seconds"]["hhem_median"] <= 1.5)
    pm_eval["PM4_latency_and_cost"] = {
        "pass": lat_ok,
        "cost_usd": 0.0,
        "gliner_median_s": summary["latency_seconds"]["gliner_median"],
        "hhem_median_s": summary["latency_seconds"]["hhem_median"],
        "bar": "cost=$0 and median <= 1.5s/answer",
    }
    summary["pass_marks"] = pm_eval

    (OUT_DIR / "summary.json").write_text(json.dumps(summary, indent=2), "utf-8")
    (OUT_DIR / "rows-t7.json").write_text(json.dumps(out_rows_t7, indent=2), "utf-8")
    (OUT_DIR / "rows-pilot.json").write_text(json.dumps(out_rows_pilot, indent=2), "utf-8")
    print("\n=== P4 SUMMARY ===")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
