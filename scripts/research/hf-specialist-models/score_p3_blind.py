"""P3 one-shot blind scorer (RUN ONCE AFTER docs/research/hf-specialist-models/p3-plan.md IS PUSHED).

Evaluates all frozen arms at their exact dev-picked thresholds on the three blind FY2026 label sets:
  - scripts/record-errors-eval/fresh-v3-labels.json
  - origin/main:scripts/record-errors-eval/fresh-v4-labels.json (read via git show if absent on branch)
  - scripts/record-errors-eval/heldout-labels.json

Measures realistic unbatched single-record CPU inference latency for every arm (PM4 <= 50 ms).
Writes summary.json and per-record.json (labelled sets only; zero raw export rows) to the run folder.
"""

import argparse
import hashlib
import json
import subprocess
import sys
import time
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np
import torch
from transformers import AutoTokenizer

SCRIPT_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPT_DIR))

from train_p3_arm3_linear import LinearTfidfClassifier, score_record_cpu as score_arm3_cpu
from train_p3_arm4_encoder import (
    MODEL_BASE,
    MODEL_ID,
    MODEL_LICENSE,
    MODEL_SHA,
    ModernBertDualClassifier,
    score_record_cpu as score_arm4_cpu,
)

# Frozen dev-picked thresholds (matching docs/research/hf-specialist-models/p3-plan.md)
FROZEN = {
    "arm2": {"share": 0.02, "max_seen": 25},
    "arm3": {"mode": "or", "tau": 0.003, "topk": 15, "min_top1": 0.15},
    "arm3_ablation_prob_only": {"mode": "prob", "tau": 0.002, "topk": 999999, "min_top1": 0.0},
    "arm4a": {"mode": "or", "tau": 0.0005, "topk": 20, "min_top1": 0.15},
    "arm4b": {"mode": "or", "tau": 0.002, "topk": 30, "min_top1": 0.15},
}

BLIND_FILES = [
    ("fresh-v3", "scripts/record-errors-eval/fresh-v3-labels.json"),
    ("fresh-v4", "scripts/record-errors-eval/fresh-v4-labels.json"),
    ("heldout", "scripts/record-errors-eval/heldout-labels.json"),
]


def load_blind_sets(repo_root: Path) -> Tuple[Dict[str, Dict], List[Tuple[str, Dict]]]:
    set_meta = {}
    all_cases: List[Tuple[str, Dict]] = []
    for sname, rel in BLIND_FILES:
        p = repo_root / rel
        if p.exists():
            raw = p.read_bytes()
            src = rel
        else:
            raw = subprocess.check_output(["git", "-C", str(repo_root), "show", f"origin/main:{rel}"])
            src = f"origin/main:{rel}"
        parsed = json.loads(raw.decode("utf-8"))
        cases = [c for c in parsed["cases"] if not c.get("excluded") and c.get("status") != "excluded"]
        code_errs = sum(1 for c in cases if any(e.get("field") in ("codes", "naics", "psc") for e in (c.get("errors") or [])))
        clean = sum(1 for c in cases if not (c.get("errors") or []))
        set_meta[sname] = {
            "source": src,
            "sha256": hashlib.sha256(raw).hexdigest(),
            "scored": len(cases),
            "excluded": len(parsed["cases"]) - len(cases),
            "code_errors": code_errs,
            "clean": clean,
            "non_code_only_errors": len(cases) - code_errs - clean,
        }
        for c in cases:
            all_cases.append((sname, c))
    return set_meta, all_cases


def apply_rule(sc: Dict, cfg: Dict) -> Tuple[bool, List[str]]:
    reasons = []
    mode = cfg["mode"]
    tau = cfg["tau"]
    topk = cfg["topk"]
    mt1 = cfg["min_top1"]

    if sc.get("in_vocab_tokens", 1) < 1:
        return False, reasons

    if sc["naics_known"] and sc["top1_p_naics"] >= mt1:
        hit = (
            (sc["p_naics"] < tau)
            if mode == "prob"
            else ((sc["p_naics"] < tau) or (sc["rank_naics"] > topk))
        )
        if hit:
            reasons.append(f"naics(p={sc['p_naics']:.5f},r={sc['rank_naics']},top1={sc['top1_naics']}:{sc['top1_p_naics']:.2f})")

    if sc["psc_known"] and sc["top1_p_psc"] >= mt1:
        hit = (
            (sc["p_psc"] < tau)
            if mode == "prob"
            else ((sc["p_psc"] < tau) or (sc["rank_psc"] > topk))
        )
        if hit:
            reasons.append(f"psc(p={sc['p_psc']:.5f},r={sc['rank_psc']},top1={sc['top1_psc']}:{sc['top1_p_psc']:.2f})")

    return len(reasons) > 0, reasons


def summarize_flags(rows: List[Dict], flag_key: str) -> Dict:
    per_set = {}
    pool_c = pool_e = pool_fa = pool_cl = pool_nc_f = pool_nc_t = 0
    for sname, _ in BLIND_FILES:
        srows = [r for r in rows if r["set"] == sname]
        e_rows = [r for r in srows if r["label_kind"] == "code_error"]
        cl_rows = [r for r in srows if r["label_kind"] == "clean"]
        nc_rows = [r for r in srows if r["label_kind"] == "non_code_error"]
        c = sum(1 for r in e_rows if r[flag_key])
        fa = sum(1 for r in cl_rows if r[flag_key])
        nc_f = sum(1 for r in nc_rows if r[flag_key])
        pool_c += c
        pool_e += len(e_rows)
        pool_fa += fa
        pool_cl += len(cl_rows)
        pool_nc_f += nc_f
        pool_nc_t += len(nc_rows)
        per_set[sname] = {
            "scored": len(srows),
            "code_errors": len(e_rows),
            "clean": len(cl_rows),
            "non_code_errors": len(nc_rows),
            "caught": c,
            "recall": round(c / len(e_rows), 4) if e_rows else None,
            "false_alarms": fa,
            "fpr": round(fa / len(cl_rows), 4) if cl_rows else None,
            "non_code_flagged": nc_f,
        }
    return {
        "pooled": {
            "scored": len(rows),
            "code_errors": pool_e,
            "clean": pool_cl,
            "non_code_errors": pool_nc_t,
            "caught": pool_c,
            "recall": round(pool_c / pool_e, 4) if pool_e else None,
            "false_alarms": pool_fa,
            "fpr": round(pool_fa / pool_cl, 4) if pool_cl else None,
            "non_code_flagged": pool_nc_f,
        },
        "per_set": per_set,
    }


def evaluate_pass_marks(
    arm_stats: Dict,
    cpu_ms_mean: float,
    bar_code_only: Dict,
    bar_all_issues: Dict,
    is_bar: bool = False,
) -> Dict:
    p = arm_stats["pooled"]
    pm1 = p["recall"] >= 0.50
    pm2 = p["fpr"] < 0.05
    pm3_vs_code = (p["caught"] > bar_code_only["caught"]) and (p["false_alarms"] <= bar_code_only["false_alarms"])
    pm3_vs_all = (p["caught"] > bar_all_issues["caught"]) and (p["false_alarms"] <= bar_all_issues["false_alarms"])
    pm4 = cpu_ms_mean <= 50.0
    all_pass = bool(pm1 and pm2 and pm3_vs_code and pm4) if not is_bar else False
    return {
        "PM1_recall_ge_50pct": {
            "bar": ">= 0.50",
            "value": p["recall"],
            "counts": f"{p['caught']}/{p['code_errors']}",
            "pass": bool(pm1),
        },
        "PM2_fpr_lt_5pct": {
            "bar": "< 0.05",
            "value": p["fpr"],
            "counts": f"{p['false_alarms']}/{p['clean']}",
            "pass": bool(pm2),
        },
        "PM3_beats_bar": {
            "bar_code_only": f">{bar_code_only['caught']} caught & <={bar_code_only['false_alarms']} FA",
            "bar_all_issues": f">{bar_all_issues['caught']} caught & <={bar_all_issues['false_alarms']} FA",
            "value": f"{p['caught']} caught, {p['false_alarms']} FA",
            "pass": bool(pm3_vs_code) if not is_bar else None,
            "pass_vs_all_issues_bar": bool(pm3_vs_all) if not is_bar else None,
        },
        "PM4_cpu_le_50ms": {
            "bar": "<= 50.0 ms/record",
            "value_ms": round(cpu_ms_mean, 4),
            "pass": bool(pm4),
        },
        "meets_p3": all_pass if not is_bar else None,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--data-dir", required=True, type=Path, help="~/benchmark-runs/p3-awards-fy18-25")
    parser.add_argument("--out-dir", required=True, type=Path, help="docs/benchmarks/runs/<date>/hf-p3-naics-psc")
    parser.add_argument("--plan-commit", required=True, type=str, help="40-char SHA of pushed p3-plan.md freeze commit")
    args = parser.parse_args()

    repo_root = Path(__file__).resolve().parents[3]
    args.out_dir.mkdir(parents=True, exist_ok=True)
    t_all0 = time.time()

    # 1. Run Arms 1 & 2 via TypeScript scorer (exact record-checks.ts & score-rare-pairs.mts logic)
    ts_out = args.data_dir / "blind_arm12.json"
    tsx_bin = repo_root / "node_modules/.bin/tsx"
    subprocess.check_call(
        [
            str(tsx_bin),
            str(SCRIPT_DIR / "p3_score_ts.mts"),
            "--split", "blind",
            "--pairs", str(args.data_dir / "pair-counts.csv"),
            "--share", str(FROZEN["arm2"]["share"]),
            "--max-seen", str(FROZEN["arm2"]["max_seen"]),
            "--out", str(ts_out),
        ]
    )
    arm12 = json.loads(ts_out.read_text(encoding="utf-8"))
    set_meta, blind_cases = load_blind_sets(repo_root)

    # Index Arm 1 & Arm 2 flags by (set, id)
    a1_code_map = {(r["set"], r["id"]): r for r in arm12["arm1_record_checks_code_only"]["rows"]}
    a1_all_map = {(r["set"], r["id"]): r for r in arm12["arm1_record_checks_all_issues"]["rows"]}
    a2_map = {(r["set"], r["id"]): r for r in arm12["arm2_rare_pairs"]["rows"]}

    # 2. Load & score Arm 3 (TF-IDF Linear) on CPU
    vmeta = torch.load(args.data_dir / "arm3_linear/vocab_and_classes.pt", map_location="cpu", weights_only=False)
    a3_ck = torch.load(args.data_dir / "arm3_linear/arm3_epoch2.pt", map_location="cpu", weights_only=False)
    w_naics = a3_ck["naics_weight"].float().numpy()
    b_naics = a3_ck["naics_bias"].float().numpy()
    w_psc = a3_ck["psc_weight"].float().numpy()
    b_psc = a3_ck["psc_bias"].float().numpy()

    # Warmup Arm 3 CPU
    for _, c in blind_cases[:10]:
        r = c["record"]
        score_arm3_cpu(
            r.get("description", ""), r.get("naics", ""), r.get("psc", ""),
            vmeta["vocab"], vmeta["idf"], vmeta["naics_to_id"], vmeta["psc_to_id"],
            vmeta["naics_classes"], vmeta["psc_classes"], w_naics, b_naics, w_psc, b_psc,
        )
    a3_scores = {}
    a3_lats = []
    for sname, c in blind_cases:
        r = c["record"]
        t0 = time.perf_counter()
        sc = score_arm3_cpu(
            r.get("description", ""), r.get("naics", ""), r.get("psc", ""),
            vmeta["vocab"], vmeta["idf"], vmeta["naics_to_id"], vmeta["psc_to_id"],
            vmeta["naics_classes"], vmeta["psc_classes"], w_naics, b_naics, w_psc, b_psc,
        )
        a3_lats.append((time.perf_counter() - t0) * 1000.0)
        a3_scores[(sname, c["id"])] = sc
    # Repeat 20x for stable sub-ms CPU latency
    t0 = time.perf_counter()
    for _ in range(20):
        for _, c in blind_cases:
            r = c["record"]
            score_arm3_cpu(
                r.get("description", ""), r.get("naics", ""), r.get("psc", ""),
                vmeta["vocab"], vmeta["idf"], vmeta["naics_to_id"], vmeta["psc_to_id"],
                vmeta["naics_classes"], vmeta["psc_classes"], w_naics, b_naics, w_psc, b_psc,
            )
    a3_cpu_mean = (time.perf_counter() - t0) * 1000.0 / (20 * len(blind_cases))

    # 3. Load & score Arm 4a and Arm 4b (ModernBERT-base) on CPU
    tokenizer = AutoTokenizer.from_pretrained(MODEL_ID, revision=MODEL_SHA)

    def run_arm4_cpu(ckpt_path: Path) -> Tuple[Dict, Dict, Dict]:
        ck = torch.load(ckpt_path, map_location="cpu", weights_only=False)
        model = ModernBertDualClassifier(MODEL_ID, MODEL_SHA, len(vmeta["naics_classes"]), len(vmeta["psc_classes"]))
        model.load_state_dict(ck["state_dict"])
        model.eval()
        # Warmup
        for _, c in blind_cases[:5]:
            r = c["record"]
            score_arm4_cpu(
                r.get("description", ""), r.get("naics", ""), r.get("psc", ""),
                tokenizer, model, vmeta["naics_to_id"], vmeta["psc_to_id"],
                vmeta["naics_classes"], vmeta["psc_classes"], 96,
            )
        scores = {}
        lats = []
        for sname, c in blind_cases:
            r = c["record"]
            t0 = time.perf_counter()
            sc = score_arm4_cpu(
                r.get("description", ""), r.get("naics", ""), r.get("psc", ""),
                tokenizer, model, vmeta["naics_to_id"], vmeta["psc_to_id"],
                vmeta["naics_classes"], vmeta["psc_classes"], 96,
            )
            lats.append((time.perf_counter() - t0) * 1000.0)
            scores[(sname, c["id"])] = sc
        arr = np.array(lats)
        lat_stats = {
            "mean": round(float(arr.mean()), 2),
            "median": round(float(np.median(arr)), 2),
            "p90": round(float(np.percentile(arr, 90)), 2),
            "max": round(float(arr.max()), 2),
        }
        return scores, lat_stats, ck["train_meta"]

    a4a_scores, a4a_lat, a4a_tmeta = run_arm4_cpu(args.data_dir / "arm4_modernbert_base/best_modernbert_base.pt")
    a4b_scores, a4b_lat, a4b_tmeta = run_arm4_cpu(args.data_dir / "arm4b_modernbert_base_scaled/best_modernbert_base.pt")

    # 4. Assemble per-record rows (labelled sets only; no raw export rows)
    per_record_rows = []
    for sname, c in blind_cases:
        k = (sname, c["id"])
        r = c["record"]
        errs = c.get("errors") or []
        has_code = any(e.get("field") in ("codes", "naics", "psc") for e in errs)
        label_kind = "code_error" if has_code else ("clean" if not errs else "non_code_error")

        a1_c = a1_code_map[k]
        a1_a = a1_all_map[k]
        a2_r = a2_map[k]
        a3_sc = a3_scores[k]
        a4a_sc = a4a_scores[k]
        a4b_sc = a4b_scores[k]

        a3_f, a3_rsn = apply_rule(a3_sc, FROZEN["arm3"])
        a3_ab_f, _ = apply_rule(a3_sc, FROZEN["arm3_ablation_prob_only"])
        a4a_f, a4a_rsn = apply_rule(a4a_sc, FROZEN["arm4a"])
        a4b_f, a4b_rsn = apply_rule(a4b_sc, FROZEN["arm4b"])

        per_record_rows.append({
            "set": sname,
            "id": c["id"],
            "label_kind": label_kind,
            "error_fields": [f"{e.get('field')}/{e.get('wrong_field') or ''}" for e in errs],
            "recorded_naics": r.get("naics"),
            "recorded_psc": r.get("psc"),
            "arm1_code_flagged": bool(a1_c["flagged"]),
            "arm1_code_rules": a1_c["rules"],
            "arm1_all_flagged": bool(a1_a["flagged"]),
            "arm1_all_rules": a1_a["rules"],
            "arm2_flagged": bool(a2_r["flagged"]),
            "arm2_pair_seen": a2_r["pair_seen"],
            "arm2_pair_share": round(a2_r["pair_share"], 6) if a2_r["pair_share"] is not None else None,
            "arm3_flagged": a3_f,
            "arm3_reasons": a3_rsn,
            "arm3_p_naics": round(a3_sc["p_naics"], 6) if a3_sc["p_naics"] is not None else None,
            "arm3_rank_naics": a3_sc["rank_naics"],
            "arm3_top1_naics": a3_sc["top1_naics"],
            "arm3_p_psc": round(a3_sc["p_psc"], 6) if a3_sc["p_psc"] is not None else None,
            "arm3_rank_psc": a3_sc["rank_psc"],
            "arm3_top1_psc": a3_sc["top1_psc"],
            "arm3_ablation_prob_flagged": a3_ab_f,
            "arm4a_flagged": a4a_f,
            "arm4a_reasons": a4a_rsn,
            "arm4a_p_naics": round(a4a_sc["p_naics"], 6) if a4a_sc["p_naics"] is not None else None,
            "arm4a_rank_naics": a4a_sc["rank_naics"],
            "arm4a_top1_naics": a4a_sc["top1_naics"],
            "arm4a_p_psc": round(a4a_sc["p_psc"], 6) if a4a_sc["p_psc"] is not None else None,
            "arm4a_rank_psc": a4a_sc["rank_psc"],
            "arm4a_top1_psc": a4a_sc["top1_psc"],
            "arm4b_flagged": a4b_f,
            "arm4b_reasons": a4b_rsn,
            "arm4b_p_naics": round(a4b_sc["p_naics"], 6) if a4b_sc["p_naics"] is not None else None,
            "arm4b_rank_naics": a4b_sc["rank_naics"],
            "arm4b_top1_naics": a4b_sc["top1_naics"],
            "arm4b_p_psc": round(a4b_sc["p_psc"], 6) if a4b_sc["p_psc"] is not None else None,
            "arm4b_rank_psc": a4b_sc["rank_psc"],
            "arm4b_top1_psc": a4b_sc["top1_psc"],
            "hybrid_arm1_or_arm3": bool(a1_c["flagged"] or a3_f),
            "hybrid_arm1_or_arm4a": bool(a1_c["flagged"] or a4a_f),
            "hybrid_arm1_or_arm4b": bool(a1_c["flagged"] or a4b_f),
        })

    # 5. Aggregate every arm & check PM1-PM4
    s_a1_code = summarize_flags(per_record_rows, "arm1_code_flagged")
    s_a1_all = summarize_flags(per_record_rows, "arm1_all_flagged")
    s_a2 = summarize_flags(per_record_rows, "arm2_flagged")
    s_a3 = summarize_flags(per_record_rows, "arm3_flagged")
    s_a3_ab = summarize_flags(per_record_rows, "arm3_ablation_prob_flagged")
    s_a4a = summarize_flags(per_record_rows, "arm4a_flagged")
    s_a4b = summarize_flags(per_record_rows, "arm4b_flagged")
    s_hyb3 = summarize_flags(per_record_rows, "hybrid_arm1_or_arm3")
    s_hyb4a = summarize_flags(per_record_rows, "hybrid_arm1_or_arm4a")
    s_hyb4b = summarize_flags(per_record_rows, "hybrid_arm1_or_arm4b")

    bar_code = s_a1_code["pooled"]
    bar_all = s_a1_all["pooled"]

    export_meta = json.loads((args.data_dir / "export_meta.json").read_text(encoding="utf-8"))
    val_curve_4a = json.loads((args.data_dir / "arm4_modernbert_base/val_curve.json").read_text(encoding="utf-8"))
    val_curve_4b = json.loads((args.data_dir / "arm4b_modernbert_base_scaled/val_curve.json").read_text(encoding="utf-8"))

    arms_summary = {
        "arm1_record_checks_code_only": {
            "role": "bar_primary",
            "model": "src/lib/usaspending/record-checks.ts (record-checks-v3, code rules)",
            "license": "repo_code",
            "base_weights": None,
            "hf_sha": None,
            "train_seconds": 0.0,
            "cpu_ms_per_record": arm12["arm1_record_checks_code_only"]["ms_per_record_cpu"],
            **s_a1_code,
            "pass_marks": evaluate_pass_marks(s_a1_code, arm12["arm1_record_checks_code_only"]["ms_per_record_cpu"], bar_code, bar_all, is_bar=True),
        },
        "arm1_record_checks_all_issues": {
            "role": "bar_reference_all_issues",
            "model": "src/lib/usaspending/record-checks.ts (record-checks-v3, any issue)",
            "license": "repo_code",
            "base_weights": None,
            "hf_sha": None,
            "train_seconds": 0.0,
            "cpu_ms_per_record": arm12["arm1_record_checks_all_issues"]["ms_per_record_cpu"],
            **s_a1_all,
            "pass_marks": evaluate_pass_marks(s_a1_all, arm12["arm1_record_checks_all_issues"]["ms_per_record_cpu"], bar_code, bar_all, is_bar=True),
        },
        "arm2_rare_pairs": {
            "role": "candidate",
            "model": "scripts/record-errors-eval/cooccur/score-rare-pairs.mts (pair-counts.csv)",
            "license": "repo_code",
            "base_weights": None,
            "hf_sha": None,
            "frozen_threshold": FROZEN["arm2"],
            "train_seconds": 2.0,
            "cpu_ms_per_record": arm12["arm2_rare_pairs"]["ms_per_record_cpu"],
            **s_a2,
            "pass_marks": evaluate_pass_marks(s_a2, arm12["arm2_rare_pairs"]["ms_per_record_cpu"], bar_code, bar_all),
        },
        "arm3_tfidf_linear": {
            "role": "candidate",
            "model": "TF-IDF (120k unigrams+bigrams) -> independent NAICS (1,205) & PSC (2,559) multinomial logistic regression",
            "license": "trained_from_scratch",
            "base_weights": "none (linear weights trained from scratch on 42.4M FY18-25 awards)",
            "hf_sha": None,
            "frozen_threshold": FROZEN["arm3"],
            "train_seconds": a3_ck["train_meta"]["total_seconds"],
            "cpu_ms_per_record": round(a3_cpu_mean, 4),
            **s_a3,
            "pass_marks": evaluate_pass_marks(s_a3, a3_cpu_mean, bar_code, bar_all),
        },
        "arm4a_modernbert_base_303k": {
            "role": "candidate",
            "model": MODEL_ID,
            "license": MODEL_LICENSE,
            "base_weights": MODEL_BASE,
            "hf_sha": MODEL_SHA,
            "commercial_ship_ok": True,
            "chinese_provenance": False,
            "frozen_threshold": FROZEN["arm4a"],
            "train_rows": a4a_tmeta["train_rows"],
            "train_seconds": a4a_tmeta.get("total_train_seconds", a4a_tmeta.get("train_seconds")),
            "val_curve_fy25": val_curve_4a,
            "cpu_ms_per_record": a4a_lat["mean"],
            "cpu_latency_stats_ms": a4a_lat,
            **s_a4a,
            "pass_marks": evaluate_pass_marks(s_a4a, a4a_lat["mean"], bar_code, bar_all),
        },
        "arm4b_modernbert_base_685k": {
            "role": "candidate_scaled",
            "model": MODEL_ID,
            "license": MODEL_LICENSE,
            "base_weights": MODEL_BASE,
            "hf_sha": MODEL_SHA,
            "commercial_ship_ok": True,
            "chinese_provenance": False,
            "frozen_threshold": FROZEN["arm4b"],
            "train_rows": a4b_tmeta["train_rows"],
            "train_seconds": a4b_tmeta.get("total_train_seconds", a4b_tmeta.get("train_seconds")),
            "val_curve_fy25": val_curve_4b,
            "cpu_ms_per_record": a4b_lat["mean"],
            "cpu_latency_stats_ms": a4b_lat,
            **s_a4b,
            "pass_marks": evaluate_pass_marks(s_a4b, a4b_lat["mean"], bar_code, bar_all),
        },
    }

    any_met = any(
        bool(v["pass_marks"].get("meets_p3"))
        for v in arms_summary.values()
        if v["role"].startswith("candidate")
    )
    met_arms = [
        k for k, v in arms_summary.items()
        if v["role"].startswith("candidate") and v["pass_marks"].get("meets_p3")
    ]

    summary = {
        "experiment": "P3",
        "name": "Self-Supervised NAICS/PSC Auditor",
        "date": "2026-12-15",
        "tester": "agy (Apple M4 Max, Mac Studio, $0)",
        "plan_freeze_commit": args.plan_commit,
        "cost_usd": 0,
        "verdict": f"MET ({', '.join(met_arms)})" if any_met else "NOT MET (0/4 standalone candidate arms passed all PM1-PM4)",
        "blind_scoring_wall_seconds": round(time.time() - t_all0, 2),
        "exports": {
            "awards_fy18_25": {
                "sql": "scripts/research/hf-specialist-models/p3_export.sql",
                "job_id": export_meta["job_id"],
                "dry_run_bytes": export_meta["dry_run_bytes"],
                "total_bytes_processed": export_meta["total_bytes_processed"],
                "total_bytes_billed": export_meta["total_bytes_billed"],
                "row_count": export_meta["row_count"],
                "naics_non_empty": export_meta["naics_non_empty"],
                "psc_non_empty": export_meta["psc_non_empty"],
                "min_fiscal_year": export_meta["min_fiscal_year"],
                "max_fiscal_year": export_meta["max_fiscal_year"],
                "columns": export_meta["columns"],
                "file_size_bytes": export_meta["file_size_bytes"],
                "sha256": export_meta["sha256"],
                "query_seconds": export_meta["query_seconds"],
                "download_seconds": export_meta["download_seconds"],
            },
            "pair_counts_fy21_25": {
                "sql": "scripts/record-errors-eval/cooccur/pair-counts.sql",
                "dry_run_bytes": 3962553276,
                "total_bytes_processed": 3962553276,
                "total_bytes_billed": 3962568704,
                "row_count": arm12["pair_counts_rows"],
                "sha256": "6ac2394642402fb593625a953261882a901436bd59ba12b5fe00498e1db6b069",
            },
        },
        "blind_sets": set_meta,
        "arms": arms_summary,
        "non_gating_diagnostics": {
            "arm3_ablation_prob_lt_0.002": {
                "frozen_threshold": FROZEN["arm3_ablation_prob_only"],
                "cpu_ms_per_record": round(a3_cpu_mean, 4),
                **s_a3_ab,
                "pass_marks": evaluate_pass_marks(s_a3_ab, a3_cpu_mean, bar_code, bar_all),
            },
            "hybrid_arm1_code_or_arm3": {
                "cpu_ms_per_record": round(arm12["arm1_record_checks_code_only"]["ms_per_record_cpu"] + a3_cpu_mean, 4),
                **s_hyb3,
                "pass_marks": evaluate_pass_marks(s_hyb3, arm12["arm1_record_checks_code_only"]["ms_per_record_cpu"] + a3_cpu_mean, bar_code, bar_all),
            },
            "hybrid_arm1_code_or_arm4a": {
                "cpu_ms_per_record": round(arm12["arm1_record_checks_code_only"]["ms_per_record_cpu"] + a4a_lat["mean"], 4),
                **s_hyb4a,
                "pass_marks": evaluate_pass_marks(s_hyb4a, arm12["arm1_record_checks_code_only"]["ms_per_record_cpu"] + a4a_lat["mean"], bar_code, bar_all),
            },
            "hybrid_arm1_code_or_arm4b": {
                "cpu_ms_per_record": round(arm12["arm1_record_checks_code_only"]["ms_per_record_cpu"] + a4b_lat["mean"], 4),
                **s_hyb4b,
                "pass_marks": evaluate_pass_marks(s_hyb4b, arm12["arm1_record_checks_code_only"]["ms_per_record_cpu"] + a4b_lat["mean"], bar_code, bar_all),
            },
        },
    }

    (args.out_dir / "summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    (args.out_dir / "per-record.json").write_text(json.dumps(per_record_rows, indent=2) + "\n", encoding="utf-8")

    print("\n=== P3 BLIND SCORING COMPLETE ===", flush=True)
    print("Verdict:", summary["verdict"], flush=True)
    for name, a in arms_summary.items():
        p = a["pooled"]
        pm = a["pass_marks"]
        print(
            f"{name:32s} | caught={p['caught']:2d}/{p['code_errors']} ({100*p['recall']:5.1f}%) | "
            f"FA={p['false_alarms']:2d}/{p['clean']} ({100*p['fpr']:4.1f}%) | cpu={a['cpu_ms_per_record']:.3f}ms | "
            f"PM1={pm['PM1_recall_ge_50pct']['pass']} PM2={pm['PM2_fpr_lt_5pct']['pass']} "
            f"PM3={pm['PM3_beats_bar']['pass']} PM4={pm['PM4_cpu_le_50ms']['pass']} -> MET={pm['meets_p3']}",
            flush=True,
        )
    print("\n=== NON-GATING DIAGNOSTICS ===", flush=True)
    for name, a in summary["non_gating_diagnostics"].items():
        p = a["pooled"]
        pm = a["pass_marks"]
        print(
            f"{name:32s} | caught={p['caught']:2d}/{p['code_errors']} ({100*p['recall']:5.1f}%) | "
            f"FA={p['false_alarms']:2d}/{p['clean']} ({100*p['fpr']:4.1f}%) | cpu={a['cpu_ms_per_record']:.3f}ms | "
            f"PM1={pm['PM1_recall_ge_50pct']['pass']} PM2={pm['PM2_fpr_lt_5pct']['pass']} "
            f"PM3={pm['PM3_beats_bar']['pass']} PM4={pm['PM4_cpu_le_50ms']['pass']}",
            flush=True,
        )


if __name__ == "__main__":
    main()
