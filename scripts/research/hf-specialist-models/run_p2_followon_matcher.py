#!/usr/bin/env python3
"""
P2 — T4 Follow-On Matching Cross-Encoder (Rung 2, Local M5 Pro MPS, $0).

Evaluates 100% clean-room non-Chinese Hugging Face cross-encoders trained strictly on
`dev109` (5-fold GroupKFold by parent PIID) against:
  - Production heuristic `src/lib/recompete/followon-match.ts` (frozen replay)
  - Non-neural structured + IDF LogisticRegression ablation (5-fold GroupKFold on dev109)
  - Zero-shot `cross-encoder/ms-marco-MiniLM-L12-v2` (33.4M, Apache-2.0, US/DE)
  - Fine-tuned `cross-encoder/ms-marco-MiniLM-L12-v2` (33.4M, Apache-2.0, US/DE)
  - Fine-tuned `answerdotai/ModernBERT-base` (149.6M, Apache-2.0, US/FR)
  - Fine-tuned `microsoft/deberta-v3-base` (184.4M, MIT, US)

Zero leakage:
  - Asserts 0 PIID overlap across dev109, holdout47, postcutoff58.
  - All training, OOF validation, and threshold selection (tau_standalone, tau_rescue)
    happen strictly on dev109.
  - holdout47 and postcutoff58 are scored once with frozen thresholds using the 5-fold
    ensemble mean probability (no per-case failure inspection on eval sets).
"""

from __future__ import annotations

import argparse
import gc
import json
import math
import os
import random
import statistics
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
import torch
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, roc_auc_score
from sklearn.model_selection import GroupKFold
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler
from transformers import (
    AutoModelForSequenceClassification,
    AutoTokenizer,
    get_cosine_schedule_with_warmup,
)

# Respect HF_HUB_OFFLINE if set; otherwise allow downloading clean-room models into local cache on fresh machines.
os.environ["TOKENIZERS_PARALLELISM"] = "false"
OFFLINE = os.environ.get("HF_HUB_OFFLINE") == "1"
DEFAULT_HF_CACHE = os.environ.get("P2_HF_CACHE", "/tmp/hf-cache-p2")

POOLS_DIR = Path(os.environ.get("P2_POOLS_DIR", "/tmp/mindy-hf-p2-pools"))
OUT_DIR = Path("docs/benchmarks/runs/2026-12-14/hf-p2-followon")
SEED = 42
MAX_LENGTH = 256
N_FOLDS = 5


def set_seed(seed: int) -> None:
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)


def norm_piid(s: str | None) -> str:
    return "".join(ch for ch in (s or "").upper() if ch.isalnum())


def norm_str(s: str | None) -> str:
    return " ".join((s or "").strip().upper().split())


def parse_ymd(s: str | None) -> float | None:
    if not s or len(s) < 10:
        return None
    try:
        dt = datetime.strptime(s[:10], "%Y-%m-%d").replace(tzinfo=timezone.utc)
        return dt.timestamp() / 86400.0
    except ValueError:
        return None


def months_between(a: str | None, b: str | None) -> float | None:
    da, db = parse_ymd(a), parse_ymd(b)
    if da is None or db is None:
        return None
    return (db - da) / 30.44


def parent_yearly_value(p: dict[str, Any]) -> float | None:
    total = None
    for k in ("total_obligation", "potential_total_value"):
        v = p.get(k)
        if isinstance(v, (int, float)) and math.isfinite(v) and v > 0:
            total = float(v)
            break
    ds = parse_ymd(p.get("period_of_performance_start"))
    de = parse_ymd(p.get("period_of_performance_current_end"))
    if total is None or ds is None or de is None or de <= ds:
        return None
    return total / max(1.0, (de - ds) / 365.25)


def fmt_money(v: Any) -> str:
    if isinstance(v, (int, float)) and math.isfinite(v) and v > 0:
        if v >= 1e6:
            return f"${v / 1e6:.2f}M"
        if v >= 1e3:
            return f"${v / 1e3:.0f}K"
        return f"${v:.0f}"
    return "unknown"


def clean_desc(s: str | None) -> str:
    if not s:
        return "none"
    return " ".join(str(s).split())[:260]


def format_pair(parent: dict[str, Any], cand: dict[str, Any]) -> tuple[str, str]:
    """Structured + semantic pair representation (pure public inputs, no prod_score/IDF leakage)."""
    p_dur = months_between(parent.get("period_of_performance_start"), parent.get("period_of_performance_current_end"))
    p_dur_s = f"{p_dur:.0f}mo" if p_dur is not None else "?"
    p_yr = parent_yearly_value(parent)

    text_a = (
        f"PARENT | Sub-agency: {parent.get('awarding_sub_agency') or '?'} "
        f"| Office: {parent.get('awarding_office') or '?'} "
        f"| State: {parent.get('place_of_performance_state') or '?'} "
        f"| NAICS: {parent.get('naics_code') or '?'} "
        f"| PSC: {parent.get('psc_code') or '?'} "
        f"| Incumbent: {parent.get('incumbent_name') or '?'} "
        f"| Period: {parent.get('period_of_performance_start') or '?'}..{parent.get('period_of_performance_current_end') or '?'} ({p_dur_s}) "
        f"| Value: {fmt_money(parent.get('total_obligation') or parent.get('potential_total_value'))} ({fmt_money(p_yr)}/yr) "
        f"| Desc: {clean_desc(parent.get('description'))}"
    )

    c_dur = months_between(cand.get("start"), cand.get("end"))
    c_dur_s = f"{c_dur:.0f}mo" if c_dur is not None else "?"
    gap = months_between(parent.get("period_of_performance_current_end"), cand.get("start"))
    gap_s = f"{gap:+.1f}mo" if gap is not None else "?"

    fam = cand.get("family_no_site") or "none"
    p_state = norm_str(parent.get("place_of_performance_state"))
    c_state = norm_str(cand.get("place_state"))
    if p_state and c_state:
        same_state = "yes" if p_state == c_state else "no"
    else:
        same_state = "unk"

    p_off = norm_str(parent.get("awarding_office"))
    c_off = norm_str(cand.get("awarding_office"))
    same_office = "yes" if (p_off and c_off and p_off == c_off) else ("no" if (p_off and c_off) else "unk")

    same_naics = "yes" if (norm_str(parent.get("naics_code")) and norm_str(parent.get("naics_code")) == norm_str(cand.get("naics_code"))) else "no"
    same_psc = "yes" if (norm_str(parent.get("psc_code")) and norm_str(parent.get("psc_code")) == norm_str(cand.get("psc_code"))) else "no"

    c_amt = cand.get("amount")
    if p_yr and isinstance(c_amt, (int, float)) and c_amt > 0:
        val_ratio = f"{c_amt / p_yr:.2f}x"
    else:
        val_ratio = "?"

    short_bridge = "yes" if cand.get("is_short") else "no"

    text_b = (
        f"CANDIDATE | Sub-agency: {cand.get('awarding_sub_agency') or '?'} "
        f"| Office: {cand.get('awarding_office') or '?'} "
        f"| State: {cand.get('place_state') or '?'} "
        f"| NAICS: {cand.get('naics_code') or '?'} "
        f"| PSC: {cand.get('psc_code') or '?'} "
        f"| Recipient: {cand.get('recipient_name') or '?'} "
        f"| Period: {cand.get('start') or '?'}..{cand.get('end') or '?'} ({c_dur_s}) "
        f"| Value: {fmt_money(c_amt)} "
        f"| MatchSignals: family={fam} same_state={same_state} same_office={same_office} "
        f"same_naics={same_naics} same_psc={same_psc} gap_mo={gap_s} val_ratio={val_ratio} short_bridge={short_bridge} "
        f"| Desc: {clean_desc(cand.get('description'))}"
    )
    return text_a, text_b


def extract_tabular_features(parent: dict[str, Any], cand: dict[str, Any]) -> list[float]:
    """13 structured + lexical IDF features for the non-neural LogisticRegression baseline."""
    p_yr = parent_yearly_value(parent)
    gap = months_between(parent.get("period_of_performance_current_end"), cand.get("start"))
    gap_abs = abs(gap) if gap is not None else 18.0
    gap_signed = gap if gap is not None else 0.0

    p_state = norm_str(parent.get("place_of_performance_state"))
    c_state = norm_str(cand.get("place_state"))
    same_state = 1.0 if (p_state and c_state and p_state == c_state) else 0.0
    diff_state = 1.0 if (p_state and c_state and p_state != c_state) else 0.0

    p_off = norm_str(parent.get("awarding_office"))
    c_off = norm_str(cand.get("awarding_office"))
    same_office = 1.0 if (p_off and c_off and p_off == c_off) else 0.0

    same_naics = 1.0 if (norm_str(parent.get("naics_code")) and norm_str(parent.get("naics_code")) == norm_str(cand.get("naics_code"))) else 0.0
    same_psc = 1.0 if (norm_str(parent.get("psc_code")) and norm_str(parent.get("psc_code")) == norm_str(cand.get("psc_code"))) else 0.0

    fam = cand.get("family_no_site")
    same_uei = 1.0 if fam in ("same_uei", "same_parent_uei") else 0.0
    same_name = 1.0 if fam == "name" else 0.0

    c_amt = cand.get("amount")
    if p_yr and isinstance(c_amt, (int, float)) and c_amt > 0:
        ratio_log = math.log10(max(0.05, min(100.0, c_amt / p_yr)))
    else:
        ratio_log = 0.0

    return [
        float(cand.get("prod_idf_sim") or 0.0),
        1.0 if cand.get("prod_has_unique") else 0.0,
        same_uei,
        same_name,
        same_state,
        diff_state,
        same_office,
        same_naics,
        same_psc,
        min(24.0, gap_abs),
        max(-12.0, min(24.0, gap_signed)),
        ratio_log,
        1.0 if cand.get("is_short") else 0.0,
    ]


def load_dataset(name: str) -> dict[str, Any]:
    path = POOLS_DIR / f"{name}.json"
    if not path.exists():
        raise FileNotFoundError(f"Missing frozen pool file: {path}")
    return json.loads(path.read_text())


def screened_candidates(case: dict[str, Any]) -> list[dict[str, Any]]:
    return [c for c in case["candidates"] if not c["screened_any"]]


def sample_train_pairs(cases: list[dict[str, Any]], seed: int) -> tuple[list[tuple[str, str]], list[int], list[list[float]]]:
    """Balanced hard-negative + random-negative + miss-calibration sampling on training parents."""
    rng = random.Random(seed)
    texts: list[tuple[str, str]] = []
    labels: list[int] = []
    feats: list[list[float]] = []

    for case in cases:
        if case["baseline"]["outcome"] in ("incomplete", "failed"):
            continue
        scr = screened_candidates(case)
        if not scr:
            continue
        target_norm = norm_piid(case["label"]["followon"])
        pos = [c for c in scr if target_norm and norm_piid(c["piid"]) == target_norm]
        negs = [c for c in scr if not (target_norm and norm_piid(c["piid"]) == target_norm)]

        if pos:
            p_cand = pos[0]
            texts.append(format_pair(case["parent"], p_cand))
            labels.append(1)
            feats.append(extract_tabular_features(case["parent"], p_cand))

            chosen_piids: set[str] = set()
            selected_negs: list[dict[str, Any]] = []

            # Up to 3 same-family non-target hard negatives (prevents blind same-incumbent false keeps)
            fam_negs = sorted(
                [c for c in negs if c.get("family_no_site") is not None],
                key=lambda x: x["prod_score"],
                reverse=True,
            )
            for c in fam_negs[:3]:
                selected_negs.append(c)
                chosen_piids.add(c["piid"])

            # Up to 7 top prod_score hard negatives
            hard_negs = sorted(
                [c for c in negs if c["piid"] not in chosen_piids],
                key=lambda x: x["prod_score"],
                reverse=True,
            )
            for c in hard_negs[:7]:
                selected_negs.append(c)
                chosen_piids.add(c["piid"])

            # Up to 4 random negatives from remaining pool
            rem = [c for c in negs if c["piid"] not in chosen_piids]
            if rem:
                for c in rng.sample(rem, min(4, len(rem))):
                    selected_negs.append(c)

            for c in selected_negs:
                texts.append(format_pair(case["parent"], c))
                labels.append(0)
                feats.append(extract_tabular_features(case["parent"], c))
        else:
            # Target not in pool: top 6 highest prod_score distractors as abstention calibration negatives
            miss_negs = sorted(negs, key=lambda x: x["prod_score"], reverse=True)[:6]
            for c in miss_negs:
                texts.append(format_pair(case["parent"], c))
                labels.append(0)
                feats.append(extract_tabular_features(case["parent"], c))

    return texts, labels, feats


def evaluate_scores(
    cases: list[dict[str, Any]],
    case_probs: dict[str, list[float]],
    tau_standalone: float,
    tau_rescue: float,
) -> dict[str, Any]:
    """Evaluate ranking diagnostics, Arm A (standalone), and Arm B (hybrid unknown recovery)."""
    # Pairwise & ranking metrics
    all_y: list[int] = []
    all_p: list[float] = []
    in_screened = 0
    top1_hit = 0
    rr_sum = 0.0

    # Arm A counts
    a_kr = a_fk = a_lr = a_fl = a_unk = a_inc = a_fail = a_exact = 0
    # Arm B counts (starts from baseline, overrides only unknown)
    b_kr = b_fk = b_lr = b_fl = b_unk = b_inc = b_fail = b_exact = 0
    # Arm B unknown-slice breakdown
    unk_total = 0
    unk_rescued_right = 0
    unk_rescued_wrong = 0
    unk_rescued_false_kept = 0
    unk_rescued_false_lost = 0
    unk_still_unknown = 0
    unk_rescued_exact_piid = 0

    for case in cases:
        piid = case["piid"]
        label_out = case["label"]["outcome"]  # 'KEPT' or 'LOST'
        target_norm = norm_piid(case["label"]["followon"])
        base = case["baseline"]
        base_out = base["outcome"]
        scr = screened_candidates(case)
        probs = case_probs.get(piid, [])

        # Pairwise & ranking diagnostics
        if scr and len(probs) == len(scr):
            ys = [1 if (target_norm and norm_piid(c["piid"]) == target_norm) else 0 for c in scr]
            all_y.extend(ys)
            all_p.extend(probs)
            if any(ys):
                in_screened += 1
                order = sorted(range(len(scr)), key=lambda i: probs[i], reverse=True)
                if ys[order[0]] == 1:
                    top1_hit += 1
                for rank_idx, idx in enumerate(order, start=1):
                    if ys[idx] == 1:
                        rr_sum += 1.0 / rank_idx
                        break

        # Helper to decide from probs + threshold
        def decide(tau: float) -> tuple[str, str | None, bool]:
            if base_out in ("incomplete", "failed"):
                return base_out, None, False
            if not scr or not probs:
                return "unknown", None, False
            best_i = int(np.argmax(probs))
            if probs[best_i] < tau:
                return "unknown", None, False
            best = scr[best_i]
            fam = best["family_with_site"] if best["prod_has_unique"] else best["family_no_site"]
            out = "kept" if fam else "lost"
            if case["narrowed"] and out == "lost":
                return "unknown", None, False
            exact = bool(target_norm and norm_piid(best["piid"]) == target_norm)
            return out, best["piid"], exact

        # Arm A: Standalone
        a_out, _, a_ex = decide(tau_standalone)
        if a_out == "incomplete":
            a_inc += 1
        elif a_out == "failed":
            a_fail += 1
        elif a_out == "unknown":
            a_unk += 1
        elif a_out == "kept":
            if label_out == "KEPT":
                a_kr += 1
            else:
                a_fk += 1
        elif a_out == "lost":
            if label_out == "LOST":
                a_lr += 1
            else:
                a_fl += 1
        if a_ex:
            a_exact += 1

        # Arm B: Hybrid Unknown Recovery
        if base_out == "unknown":
            unk_total += 1
            b_out, _, b_ex = decide(tau_rescue)
            if b_out == "unknown":
                unk_still_unknown += 1
            else:
                if (b_out == "kept" and label_out == "KEPT") or (b_out == "lost" and label_out == "LOST"):
                    unk_rescued_right += 1
                else:
                    unk_rescued_wrong += 1
                    if b_out == "kept" and label_out == "LOST":
                        unk_rescued_false_kept += 1
                    elif b_out == "lost" and label_out == "KEPT":
                        unk_rescued_false_lost += 1
                if b_ex:
                    unk_rescued_exact_piid += 1
        else:
            b_out = base_out
            b_ex = bool(base["exact_piid"])

        if b_out == "incomplete":
            b_inc += 1
        elif b_out == "failed":
            b_fail += 1
        elif b_out == "unknown":
            b_unk += 1
        elif b_out == "kept":
            if label_out == "KEPT":
                b_kr += 1
            else:
                b_fk += 1
        elif b_out == "lost":
            if label_out == "LOST":
                b_lr += 1
            else:
                b_fl += 1
        if b_ex:
            b_exact += 1

    n = len(cases)
    auc = float(roc_auc_score(all_y, all_p)) if len(set(all_y)) == 2 else None
    ap = float(average_precision_score(all_y, all_p)) if len(set(all_y)) == 2 else None
    decisive_rescued = unk_rescued_right + unk_rescued_wrong
    decisive_acc = (unk_rescued_right / decisive_rescued) if decisive_rescued > 0 else None

    return {
        "n_cases": n,
        "ranking": {
            "in_screened": in_screened,
            "top1_hit": top1_hit,
            "top1_recall": round(top1_hit / in_screened, 4) if in_screened else 0.0,
            "mrr": round(rr_sum / in_screened, 4) if in_screened else 0.0,
            "pair_auc": round(auc, 4) if auc is not None else None,
            "pair_ap": round(ap, 4) if ap is not None else None,
        },
        "arm_a_standalone": {
            "tau": tau_standalone,
            "kept_right": a_kr,
            "false_kept": a_fk,
            "lost_right": a_lr,
            "false_lost": a_fl,
            "unknown": a_unk,
            "incomplete": a_inc,
            "failed": a_fail,
            "exact_piid": a_exact,
            "correct": a_kr + a_lr,
            "accuracy": round((a_kr + a_lr) / n, 4),
            "total_wrong": a_fk + a_fl,
        },
        "arm_b_hybrid": {
            "tau": tau_rescue,
            "kept_right": b_kr,
            "false_kept": b_fk,
            "lost_right": b_lr,
            "false_lost": b_fl,
            "unknown": b_unk,
            "incomplete": b_inc,
            "failed": b_fail,
            "exact_piid": b_exact,
            "correct": b_kr + b_lr,
            "accuracy": round((b_kr + b_lr) / n, 4),
            "total_wrong": b_fk + b_fl,
            "unknown_slice": {
                "baseline_unknowns": unk_total,
                "rescued_right": unk_rescued_right,
                "rescued_wrong": unk_rescued_wrong,
                "rescued_false_kept": unk_rescued_false_kept,
                "rescued_false_lost": unk_rescued_false_lost,
                "still_unknown": unk_still_unknown,
                "rescued_exact_piid": unk_rescued_exact_piid,
                "decisive_accuracy": round(decisive_acc, 4) if decisive_acc is not None else None,
            },
        },
    }


def calibrate_thresholds_on_dev_oof(
    dev_cases: list[dict[str, Any]],
    dev_oof_probs: dict[str, list[float]],
) -> tuple[float, float]:
    """Calibrate tau_standalone and tau_rescue strictly on dev109 OOF per p2-plan.md Section 4."""
    grid = [round(0.10 + 0.025 * i, 3) for i in range(35)]  # 0.100 .. 0.950

    # 1. tau_standalone: maximize correct subject to false_kept <= 1 and total_wrong <= 3
    best_a = (-1, -1, 0.5)
    for tau in grid:
        ev = evaluate_scores(dev_cases, dev_oof_probs, tau, 0.95)["arm_a_standalone"]
        if ev["false_kept"] <= 1 and ev["total_wrong"] <= 3:
            key = (ev["correct"], ev["exact_piid"], tau)
            if key > best_a:
                best_a = key
    if best_a[0] < 0:
        # Fallback if no tau meets strict constraint: minimize wrong then maximize correct
        best_fb = (-1000, -1, 0.5)
        for tau in grid:
            ev = evaluate_scores(dev_cases, dev_oof_probs, tau, 0.95)["arm_a_standalone"]
            key = (-ev["false_kept"] * 10 - ev["total_wrong"], ev["correct"], tau)
            if key > best_fb:
                best_fb = key
        tau_a = best_fb[2]
    else:
        tau_a = best_a[2]

    # 2. tau_rescue: on dev109 baseline unknowns, maximize rescued_right subject to 0 new false_kept and >=80% decisive acc
    best_b = (-1, 0.95)
    for tau in grid:
        sl = evaluate_scores(dev_cases, dev_oof_probs, tau_a, tau)["arm_b_hybrid"]["unknown_slice"]
        dec = sl["rescued_right"] + sl["rescued_wrong"]
        if sl["rescued_false_kept"] == 0 and (dec == 0 or (sl["rescued_right"] / dec) >= 0.80):
            key = (sl["rescued_right"], tau)  # tie-break: higher tau for safety
            if key > best_b:
                best_b = key
    tau_b = best_b[1]
    return float(tau_a), float(tau_b)


def score_cases_with_model(
    model: torch.nn.Module,
    tokenizer: Any,
    cases: list[dict[str, Any]],
    device: str,
    batch_size: int = 128,
) -> tuple[dict[str, list[float]], list[float]]:
    """Run batched inference over all screened candidate pools; returns probs per case and per-parent latencies."""
    model.eval()
    case_probs: dict[str, list[float]] = {}
    latencies: list[float] = []

    with torch.no_grad():
        for case_idx, case in enumerate(cases):
            scr = screened_candidates(case)
            if not scr:
                case_probs[case["piid"]] = []
                continue
            t0 = time.perf_counter()
            pairs = [format_pair(case["parent"], c) for c in scr]
            probs: list[float] = []
            for start in range(0, len(pairs), batch_size):
                chunk = pairs[start : start + batch_size]
                a_list = [x[0] for x in chunk]
                b_list = [x[1] for x in chunk]
                enc = tokenizer(
                    a_list,
                    b_list,
                    padding=True,
                    truncation=True,
                    max_length=MAX_LENGTH,
                    return_tensors="pt",
                )
                enc = {k: v.to(device) for k, v in enc.items()}
                logits = model(**enc).logits.squeeze(-1)
                if logits.ndim == 0:
                    logits = logits.unsqueeze(0)
                p = torch.sigmoid(logits.float()).cpu().numpy().tolist()
                probs.extend(p)
            if device == "mps":
                torch.mps.synchronize()
                if (case_idx + 1) % 50 == 0:
                    torch.mps.empty_cache()
            latencies.append(time.perf_counter() - t0)
            case_probs[case["piid"]] = probs

    return case_probs, latencies


def train_one_fold(
    model_id: str,
    hf_home: str,
    train_texts: list[tuple[str, str]],
    train_labels: list[int],
    epochs: int,
    lr: float,
    device: str,
    seed: int,
) -> tuple[torch.nn.Module, Any]:
    cache_dir = f"{hf_home}/hub" if Path(f"{hf_home}/hub").exists() else f"{DEFAULT_HF_CACHE}/hub"
    set_seed(seed)
    tokenizer = AutoTokenizer.from_pretrained(model_id, cache_dir=cache_dir, local_files_only=OFFLINE)
    model = AutoModelForSequenceClassification.from_pretrained(
        model_id,
        num_labels=1,
        dtype=torch.float32,
        ignore_mismatched_sizes=True,
        cache_dir=cache_dir,
        local_files_only=OFFLINE,
    ).to(device)

    optimizer = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=0.01)
    batch_size = 16
    grad_accum = 2
    n = len(train_texts)
    steps_per_epoch = math.ceil(math.ceil(n / batch_size) / grad_accum)
    total_steps = max(1, steps_per_epoch * epochs)
    scheduler = get_cosine_schedule_with_warmup(
        optimizer,
        num_warmup_steps=max(1, int(0.10 * total_steps)),
        num_training_steps=total_steps,
    )
    loss_fn = torch.nn.BCEWithLogitsLoss(pos_weight=torch.tensor([4.0], device=device))

    indices = list(range(n))
    rng = random.Random(seed)
    model.train()

    for ep in range(epochs):
        rng.shuffle(indices)
        optimizer.zero_grad()
        step_in_accum = 0
        for start in range(0, n, batch_size):
            batch_idx = indices[start : start + batch_size]
            a_list = [train_texts[i][0] for i in batch_idx]
            b_list = [train_texts[i][1] for i in batch_idx]
            y = torch.tensor([float(train_labels[i]) for i in batch_idx], device=device)

            enc = tokenizer(
                a_list,
                b_list,
                padding=True,
                truncation=True,
                max_length=MAX_LENGTH,
                return_tensors="pt",
            )
            enc = {k: v.to(device) for k, v in enc.items()}
            logits = model(**enc).logits.squeeze(-1)
            if logits.ndim == 0:
                logits = logits.unsqueeze(0)
            loss = loss_fn(logits, y) / grad_accum
            if not torch.isfinite(loss):
                raise RuntimeError(f"Non-finite loss detected in {model_id} epoch={ep} start={start}")
            loss.backward()
            step_in_accum += 1

            is_last = (start + batch_size) >= n
            if step_in_accum == grad_accum or is_last:
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                optimizer.step()
                scheduler.step()
                optimizer.zero_grad()
                step_in_accum = 0

    return model, tokenizer


def check_pass_marks(ho_eval: dict[str, Any], pc_eval: dict[str, Any]) -> dict[str, Any]:
    """Check frozen pass marks from docs/research/hf-specialist-models/p2-plan.md Section 5."""
    pc_a = pc_eval["arm_a_standalone"]
    ho_a = ho_eval["arm_a_standalone"]
    arm_a_checks = {
        "pc_correct_ge_43": pc_a["correct"] >= 43,
        "pc_exact_piid_ge_42": pc_a["exact_piid"] >= 42,
        "pc_false_kept_le_2": pc_a["false_kept"] <= 2,
        "pc_total_wrong_le_4": pc_a["total_wrong"] <= 4,
        "ho_correct_ge_32": ho_a["correct"] >= 32,
        "ho_false_kept_le_1": ho_a["false_kept"] <= 1,
    }
    arm_a_pass = all(arm_a_checks.values())

    pc_u = pc_eval["arm_b_hybrid"]["unknown_slice"]
    ho_u = ho_eval["arm_b_hybrid"]["unknown_slice"]
    arm_b_checks = {
        "pc_zero_false_kept": pc_u["rescued_false_kept"] == 0,
        "ho_zero_false_kept": ho_u["rescued_false_kept"] == 0,
        "pc_decisive_acc_ge_80": (pc_u["decisive_accuracy"] is not None and pc_u["decisive_accuracy"] >= 0.80),
        "ho_decisive_acc_ge_80": (ho_u["decisive_accuracy"] is not None and ho_u["decisive_accuracy"] >= 0.80),
        "pc_rescued_right_ge_5": pc_u["rescued_right"] >= 5,
        "ho_rescued_right_ge_3": ho_u["rescued_right"] >= 3,
    }
    arm_b_pass = all(arm_b_checks.values())

    return {
        "arm_a_pass": arm_a_pass,
        "arm_a_checks": arm_a_checks,
        "arm_b_pass": arm_b_pass,
        "arm_b_checks": arm_b_checks,
        "overall_pass": arm_a_pass or arm_b_pass,
    }


def run_logistic_baseline(
    dev_cases: list[dict[str, Any]],
    ho_cases: list[dict[str, Any]],
    pc_cases: list[dict[str, Any]],
    fold_splits: list[tuple[np.ndarray, np.ndarray]],
) -> dict[str, Any]:
    t0 = time.perf_counter()
    dev_oof: dict[str, list[float]] = {}
    ho_fold_probs: list[dict[str, list[float]]] = []
    pc_fold_probs: list[dict[str, list[float]]] = []

    for fold_idx, (tr_idx, va_idx) in enumerate(fold_splits):
        tr_cases = [dev_cases[i] for i in tr_idx]
        va_cases = [dev_cases[i] for i in va_idx]
        _, tr_y, tr_x = sample_train_pairs(tr_cases, SEED + fold_idx)

        clf = Pipeline([
            ("scaler", StandardScaler()),
            ("lr", LogisticRegression(C=0.5, class_weight={0: 1.0, 1: 4.0}, max_iter=1000, random_state=SEED)),
        ])
        clf.fit(np.array(tr_x), np.array(tr_y))

        for case in va_cases:
            scr = screened_candidates(case)
            if not scr:
                dev_oof[case["piid"]] = []
            else:
                X = np.array([extract_tabular_features(case["parent"], c) for c in scr])
                dev_oof[case["piid"]] = clf.predict_proba(X)[:, 1].tolist()

        for target_cases, collector in ((ho_cases, ho_fold_probs), (pc_cases, pc_fold_probs)):
            fp: dict[str, list[float]] = {}
            for case in target_cases:
                scr = screened_candidates(case)
                if not scr:
                    fp[case["piid"]] = []
                else:
                    X = np.array([extract_tabular_features(case["parent"], c) for c in scr])
                    fp[case["piid"]] = clf.predict_proba(X)[:, 1].tolist()
            collector.append(fp)

    ho_probs = {
        c["piid"]: np.mean([fp[c["piid"]] for fp in ho_fold_probs], axis=0).tolist() if ho_fold_probs[0][c["piid"]] else []
        for c in ho_cases
    }
    pc_probs = {
        c["piid"]: np.mean([fp[c["piid"]] for fp in pc_fold_probs], axis=0).tolist() if pc_fold_probs[0][c["piid"]] else []
        for c in pc_cases
    }

    tau_a, tau_b = calibrate_thresholds_on_dev_oof(dev_cases, dev_oof)
    dev_ev = evaluate_scores(dev_cases, dev_oof, tau_a, tau_b)
    ho_ev = evaluate_scores(ho_cases, ho_probs, tau_a, tau_b)
    pc_ev = evaluate_scores(pc_cases, pc_probs, tau_a, tau_b)
    checks = check_pass_marks(ho_ev, pc_ev)
    elapsed = time.perf_counter() - t0

    return {
        "name": "logistic_structured_idf",
        "hf_id": None,
        "license": "BSD-3 (scikit-learn)",
        "mode": "5-fold tabular+IDF baseline (no neural text)",
        "wall_seconds": round(elapsed, 2),
        "median_pool_latency_s": 0.001,
        "tau_standalone": tau_a,
        "tau_rescue": tau_b,
        "dev109_oof": dev_ev,
        "holdout47": ho_ev,
        "postcutoff58": pc_ev,
        "pass_marks": checks,
    }


def run_zeroshot_neural(
    name: str,
    model_id: str,
    hf_home: str,
    license_str: str,
    dev_cases: list[dict[str, Any]],
    ho_cases: list[dict[str, Any]],
    pc_cases: list[dict[str, Any]],
    device: str,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    cache_dir = f"{hf_home}/hub" if Path(f"{hf_home}/hub").exists() else f"{DEFAULT_HF_CACHE}/hub"
    tokenizer = AutoTokenizer.from_pretrained(model_id, cache_dir=cache_dir, local_files_only=OFFLINE)
    model = AutoModelForSequenceClassification.from_pretrained(
        model_id,
        dtype=torch.float32,
        cache_dir=cache_dir,
        local_files_only=OFFLINE,
    ).to(device)

    dev_probs, l1 = score_cases_with_model(model, tokenizer, dev_cases, device)
    ho_probs, l2 = score_cases_with_model(model, tokenizer, ho_cases, device)
    pc_probs, l3 = score_cases_with_model(model, tokenizer, pc_cases, device)

    tau_a, tau_b = calibrate_thresholds_on_dev_oof(dev_cases, dev_probs)
    dev_ev = evaluate_scores(dev_cases, dev_probs, tau_a, tau_b)
    ho_ev = evaluate_scores(ho_cases, ho_probs, tau_a, tau_b)
    pc_ev = evaluate_scores(pc_cases, pc_probs, tau_a, tau_b)
    checks = check_pass_marks(ho_ev, pc_ev)

    del model, tokenizer
    gc.collect()
    if device == "mps":
        torch.mps.empty_cache()

    elapsed = time.perf_counter() - t0
    return {
        "name": name,
        "hf_id": model_id,
        "license": license_str,
        "mode": "zero-shot (thresholds calibrated on dev109)",
        "wall_seconds": round(elapsed, 2),
        "median_pool_latency_s": round(statistics.median(l1 + l2 + l3), 4),
        "tau_standalone": tau_a,
        "tau_rescue": tau_b,
        "dev109_oof": dev_ev,
        "holdout47": ho_ev,
        "postcutoff58": pc_ev,
        "pass_marks": checks,
    }


def run_finetuned_neural(
    name: str,
    model_id: str,
    hf_home: str,
    license_str: str,
    epochs: int,
    lr: float,
    dev_cases: list[dict[str, Any]],
    ho_cases: list[dict[str, Any]],
    pc_cases: list[dict[str, Any]],
    fold_splits: list[tuple[np.ndarray, np.ndarray]],
    device: str,
    infer_batch_size: int = 64,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    dev_oof: dict[str, list[float]] = {}
    ho_fold_probs: list[dict[str, list[float]]] = []
    pc_fold_probs: list[dict[str, list[float]]] = []
    all_latencies: list[float] = []

    for fold_idx, (tr_idx, va_idx) in enumerate(fold_splits):
        f_t0 = time.perf_counter()
        tr_cases = [dev_cases[i] for i in tr_idx]
        va_cases = [dev_cases[i] for i in va_idx]
        tr_texts, tr_labels, _ = sample_train_pairs(tr_cases, SEED + fold_idx)

        model, tokenizer = train_one_fold(
            model_id=model_id,
            hf_home=hf_home,
            train_texts=tr_texts,
            train_labels=tr_labels,
            epochs=epochs,
            lr=lr,
            device=device,
            seed=SEED + fold_idx,
        )

        va_p, l_va = score_cases_with_model(model, tokenizer, va_cases, device, batch_size=infer_batch_size)
        ho_p, l_ho = score_cases_with_model(model, tokenizer, ho_cases, device, batch_size=infer_batch_size)
        pc_p, l_pc = score_cases_with_model(model, tokenizer, pc_cases, device, batch_size=infer_batch_size)

        dev_oof.update(va_p)
        ho_fold_probs.append(ho_p)
        pc_fold_probs.append(pc_p)
        all_latencies.extend(l_va + l_ho + l_pc)

        f_sec = time.perf_counter() - f_t0
        print(f"  [{name}] fold {fold_idx + 1}/{N_FOLDS} done in {f_sec:.1f}s (train_pairs={len(tr_texts)}, pos={sum(tr_labels)})", flush=True)

        del model, tokenizer
        gc.collect()
        if device == "mps":
            torch.mps.empty_cache()

    ho_probs = {
        c["piid"]: np.mean([fp[c["piid"]] for fp in ho_fold_probs], axis=0).tolist() if ho_fold_probs[0][c["piid"]] else []
        for c in ho_cases
    }
    pc_probs = {
        c["piid"]: np.mean([fp[c["piid"]] for fp in pc_fold_probs], axis=0).tolist() if pc_fold_probs[0][c["piid"]] else []
        for c in pc_cases
    }

    tau_a, tau_b = calibrate_thresholds_on_dev_oof(dev_cases, dev_oof)
    dev_ev = evaluate_scores(dev_cases, dev_oof, tau_a, tau_b)
    ho_ev = evaluate_scores(ho_cases, ho_probs, tau_a, tau_b)
    pc_ev = evaluate_scores(pc_cases, pc_probs, tau_a, tau_b)
    checks = check_pass_marks(ho_ev, pc_ev)
    elapsed = time.perf_counter() - t0

    return {
        "name": name,
        "hf_id": model_id,
        "license": license_str,
        "mode": f"5-fold fine-tuned on dev109 ({epochs} ep, lr={lr})",
        "wall_seconds": round(elapsed, 2),
        "median_pool_latency_s": round(statistics.median(all_latencies), 4),
        "tau_standalone": tau_a,
        "tau_rescue": tau_b,
        "dev109_oof": dev_ev,
        "holdout47": ho_ev,
        "postcutoff58": pc_ev,
        "pass_marks": checks,
    }


def print_summary_row(res: dict[str, Any]) -> None:
    for split_name, key in (("dev109 OOF", "dev109_oof"), ("holdout47", "holdout47"), ("postcutoff58", "postcutoff58")):
        ev = res[key]
        rk = ev["ranking"]
        aa = ev["arm_a_standalone"]
        ab = ev["arm_b_hybrid"]
        us = ab["unknown_slice"]
        print(
            f"  {split_name:12s} | Top1={rk['top1_hit']}/{rk['in_screened']} ({rk['top1_recall']:.3f}) MRR={rk['mrr']:.3f} AUC={rk['pair_auc']} "
            f"| ArmA(t={aa['tau']:.3f}): {aa['correct']}/{ev['n_cases']} (KR={aa['kept_right']} FK={aa['false_kept']} LR={aa['lost_right']} FL={aa['false_lost']} UNK={aa['unknown']} PIID={aa['exact_piid']}) "
            f"| ArmB(t={ab['tau']:.3f}): {ab['correct']}/{ev['n_cases']} [unk rescue: +{us['rescued_right']} right / {us['rescued_wrong']} wrong (FK={us['rescued_false_kept']}) of {us['baseline_unknowns']}]",
            flush=True,
        )
    pm = res["pass_marks"]
    print(f"  PASS MARKS   | Arm A: {'PASS' if pm['arm_a_pass'] else 'NOT MET'} {pm['arm_a_checks']} | Arm B: {'PASS' if pm['arm_b_pass'] else 'NOT MET'} {pm['arm_b_checks']}", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description="P2 T4 Follow-On Matching Cross-Encoder")
    parser.add_argument(
        "--arms",
        type=str,
        default="logistic_structured_idf,minilm_l12_zeroshot,minilm_l12_finetuned,modernbert_base_finetuned,deberta_v3_base_finetuned",
        help="Comma-separated list of arms to run (in order); cached arms in P2_POOLS_DIR/arm_results are reused unless --no-cache.",
    )
    parser.add_argument("--no-cache", action="store_true", help="Ignore cached per-arm JSON results.")
    args = parser.parse_args()
    selected_arms = [a.strip() for a in args.arms.split(",") if a.strip()]

    t_all = time.perf_counter()
    device = "mps" if torch.backends.mps.is_available() else "cpu"
    print(f"=== P2 T4 Follow-On Matching Cross-Encoder (device={device}, $0 local) ===", flush=True)

    dev_ds = load_dataset("dev109")
    ho_ds = load_dataset("holdout47")
    pc_ds = load_dataset("postcutoff58")

    dev_cases = dev_ds["cases"]
    ho_cases = ho_ds["cases"]
    pc_cases = pc_ds["cases"]

    # Strict zero-overlap assertion
    s_dev = {c["piid"] for c in dev_cases}
    s_ho = {c["piid"] for c in ho_cases}
    s_pc = {c["piid"] for c in pc_cases}
    assert len(s_dev & s_ho) == 0, "Leakage: dev109 overlaps holdout47"
    assert len(s_dev & s_pc) == 0, "Leakage: dev109 overlaps postcutoff58"
    assert len(s_ho & s_pc) == 0, "Leakage: holdout47 overlaps postcutoff58"
    print(f"Zero-overlap verified: dev109={len(s_dev)}, holdout47={len(s_ho)}, postcutoff58={len(s_pc)}", flush=True)

    # Fixed 5-fold GroupKFold split by parent PIID on dev109
    gkf = GroupKFold(n_splits=N_FOLDS)
    groups = np.array([c["piid"] for c in dev_cases])
    fold_splits = list(gkf.split(dev_cases, groups=groups))

    # Production baseline summary
    prod_baseline = {}
    for name, ds in (("dev109", dev_ds), ("holdout47", ho_ds), ("postcutoff58", pc_ds)):
        cases = ds["cases"]
        in_scr = sum(1 for c in cases if c["pool_stats"]["target_in_screened_pool"])
        top1 = 0
        for c in cases:
            if not c["pool_stats"]["target_in_screened_pool"]:
                continue
            scr = screened_candidates(c)
            best = max(scr, key=lambda x: x["prod_score"])
            if norm_piid(best["piid"]) == norm_piid(c["label"]["followon"]):
                top1 += 1
        prod_baseline[name] = {
            **ds["meta"]["baseline_summary"],
            "correct": ds["meta"]["baseline_summary"]["kept_right"] + ds["meta"]["baseline_summary"]["lost_right"],
            "in_screened": in_scr,
            "raw_top1_hit": top1,
            "raw_top1_recall": round(top1 / in_scr, 4) if in_scr else 0.0,
        }

    arm_cache_dir = POOLS_DIR / "arm_results"
    arm_cache_dir.mkdir(parents=True, exist_ok=True)
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    arm_runners: dict[str, Any] = {
        "logistic_structured_idf": (
            "Non-neural structured + IDF LogisticRegression baseline (5-fold dev109)",
            lambda: run_logistic_baseline(dev_cases, ho_cases, pc_cases, fold_splits),
        ),
        "minilm_l12_zeroshot": (
            "Zero-shot cross-encoder/ms-marco-MiniLM-L12-v2 (33.4M, Apache-2.0)",
            lambda: run_zeroshot_neural(
                name="minilm_l12_zeroshot",
                model_id="cross-encoder/ms-marco-MiniLM-L12-v2",
                hf_home="/tmp/hf-cache-p7",
                license_str="Apache-2.0",
                dev_cases=dev_cases,
                ho_cases=ho_cases,
                pc_cases=pc_cases,
                device=device,
            ),
        ),
        "minilm_l12_finetuned": (
            "Fine-tuned cross-encoder/ms-marco-MiniLM-L12-v2 (33.4M, Apache-2.0, 5-fold)",
            lambda: run_finetuned_neural(
                name="minilm_l12_finetuned",
                model_id="cross-encoder/ms-marco-MiniLM-L12-v2",
                hf_home="/tmp/hf-cache-p7",
                license_str="Apache-2.0",
                epochs=5,
                lr=3e-5,
                dev_cases=dev_cases,
                ho_cases=ho_cases,
                pc_cases=pc_cases,
                fold_splits=fold_splits,
                device=device,
                infer_batch_size=128,
            ),
        ),
        "modernbert_base_finetuned": (
            "Fine-tuned answerdotai/ModernBERT-base (149.6M, Apache-2.0, 5-fold)",
            lambda: run_finetuned_neural(
                name="modernbert_base_finetuned",
                model_id="answerdotai/ModernBERT-base",
                hf_home="/tmp/hf-cache-p2",
                license_str="Apache-2.0",
                epochs=4,
                lr=2e-5,
                dev_cases=dev_cases,
                ho_cases=ho_cases,
                pc_cases=pc_cases,
                fold_splits=fold_splits,
                device=device,
                infer_batch_size=64,
            ),
        ),
        "deberta_v3_base_finetuned": (
            "Fine-tuned microsoft/deberta-v3-base (184.4M, MIT, 5-fold, fp32)",
            lambda: run_finetuned_neural(
                name="deberta_v3_base_finetuned",
                model_id="microsoft/deberta-v3-base",
                hf_home="/tmp/hf-cache-p2",
                license_str="MIT",
                epochs=4,
                lr=2e-5,
                dev_cases=dev_cases,
                ho_cases=ho_cases,
                pc_cases=pc_cases,
                fold_splits=fold_splits,
                device=device,
                infer_batch_size=32,
            ),
        ),
    }

    canonical_order = list(arm_runners.keys())

    def flush_results() -> None:
        ordered: list[dict[str, Any]] = []
        for arm_name in canonical_order:
            p = arm_cache_dir / f"{arm_name}.json"
            if p.exists():
                ordered.append(json.loads(p.read_text()))
        total_sec = round(sum(float(x.get("wall_seconds", 0.0)) for x in ordered), 2)
        out_payload = {
            "meta": {
                "experiment": "P2 T4 Follow-On Matching Cross-Encoder",
                "run_at": datetime.now(timezone.utc).isoformat(),
                "device": device,
                "cost_usd": 0.0,
                "total_wall_seconds": total_sec,
                "seed": SEED,
                "max_length": MAX_LENGTH,
                "n_folds": N_FOLDS,
                "pool_meta": {
                    "dev109": dev_ds["meta"],
                    "holdout47": ho_ds["meta"],
                    "postcutoff58": pc_ds["meta"],
                },
            },
            "production_baseline": prod_baseline,
            "models": ordered,
        }
        (OUT_DIR / "results.json").write_text(json.dumps(out_payload, indent=2) + "\n")

    for idx, arm_name in enumerate(selected_arms, start=1):
        if arm_name not in arm_runners:
            raise ValueError(f"Unknown arm: {arm_name}")
        desc, fn = arm_runners[arm_name]
        cache_file = arm_cache_dir / f"{arm_name}.json"
        if cache_file.exists() and not args.no_cache:
            print(f"\n--- [{idx}/{len(selected_arms)}] {desc} [CACHED] ---", flush=True)
            res = json.loads(cache_file.read_text())
        else:
            print(f"\n--- [{idx}/{len(selected_arms)}] {desc} ---", flush=True)
            res = fn()
            cache_file.write_text(json.dumps(res, indent=2) + "\n")
        print_summary_row(res)
        flush_results()

    print(f"\n=== Done in {time.perf_counter() - t_all:.1f}s ($0.00). Saved {OUT_DIR / 'results.json'} ===", flush=True)


if __name__ == "__main__":
    main()
