#!/usr/bin/env python3
"""
P7 Benchmark: MRR ("Mindy Reverse") Semantic Relevance & Small-Business Discovery
Frozen plan: docs/research/hf-specialist-models/p7-plan.md

Compares Mindy's literal word-stemmer (`src/lib/mrr/award-relevance.ts`) against
5 ungated, clean-room non-Chinese Apache-2.0 Hugging Face rerankers & bi-encoders
on 840 blind hand-labeled GovCon requirement<->work pairs:
  - Set 1: tests/fixtures/anyword-matching-2026-11-14 (n=403; 103 True / 300 False)
  - Set 2: tests/fixtures/saved-search-relevance-2026-11-14 (n=437; 111 True / 326 False)
Plus qualitative check on docs/market-research/samples/2026-10-07-vandenberg-saber/.
"""

from __future__ import annotations

import json
import math
import re
import time
from collections import defaultdict
from pathlib import Path
from typing import Any

import numpy as np
import torch
from sentence_transformers import CrossEncoder, SentenceTransformer
from sklearn.metrics import average_precision_score, roc_auc_score

REPO_ROOT = Path(__file__).resolve().parents[3]
SET1_DIR = REPO_ROOT / "tests/fixtures/anyword-matching-2026-11-14"
SET2_DIR = REPO_ROOT / "tests/fixtures/saved-search-relevance-2026-11-14"
VANDENBERG_PATH = REPO_ROOT / "docs/market-research/samples/2026-10-07-vandenberg-saber/Mindy-MRR-Vandenberg-SABER-evidence.json"
OUT_DIR = REPO_ROOT / "docs/benchmarks/runs/2026-12-14/hf-p7-mrr-relevance"

# Exact port of src/lib/mrr/award-relevance.ts lines 28-61
GENERIC = {
    "and", "the", "for", "with", "from", "into", "services", "service", "support", "maintenance",
    "general", "management", "operations", "operation", "work", "works", "various", "misc",
    "miscellaneous", "other", "program", "project", "contract", "requirement", "requirements",
    "type", "base", "installation", "facility", "facilities",
}

MODELS = [
    {
        "id": "cross-encoder/ms-marco-MiniLM-L12-v2",
        "kind": "cross_encoder",
        "pure_us_eu_lineage": True,
        "base": "microsoft/MiniLM-L12-H384-uncased (US)",
        "license": "Apache-2.0",
        "max_length": 512,
    },
    {
        "id": "cross-encoder/ms-marco-electra-base",
        "kind": "cross_encoder",
        "pure_us_eu_lineage": True,
        "base": "google/electra-base-discriminator (US)",
        "license": "Apache-2.0",
        "max_length": 512,
    },
    {
        "id": "lightonai/modernbert-embed-large",
        "kind": "bi_encoder",
        "pure_us_eu_lineage": True,
        "base": "answerdotai/ModernBERT-large (US/France)",
        "license": "Apache-2.0",
        "query_prefix": "search_query: ",
        "doc_prefix": "search_document: ",
    },
    {
        "id": "cross-encoder/ettin-reranker-150m-v1",
        "kind": "cross_encoder",
        "pure_us_eu_lineage": False,  # US ModernBERT student; MSE-distilled from mxbai-rerank-large-v2
        "base": "jhu-clsp/ettin-encoder-150m (US ModernBERT; distilled from mxbai-rerank-large-v2)",
        "license": "Apache-2.0",
        "max_length": 1024,
    },
    {
        "id": "cross-encoder/ettin-reranker-400m-v1",
        "kind": "cross_encoder",
        "pure_us_eu_lineage": False,  # US ModernBERT student; MSE-distilled from mxbai-rerank-large-v2
        "base": "jhu-clsp/ettin-encoder-400m (US ModernBERT; distilled from mxbai-rerank-large-v2)",
        "license": "Apache-2.0",
        "max_length": 1024,
    },
]


def requirement_terms(requirement: str) -> list[str]:
    terms: list[str] = []
    for raw in re.split(r"[^A-Za-z0-9-]+", requirement):
        if not raw:
            continue
        word = re.sub(r"-+$", "", raw)
        acronym = bool(re.match(r"^[A-Z]{2,3}$", word))
        if not acronym and len(word) < 4:
            continue
        if word.lower() in GENERIC:
            continue
        term = word if acronym else word.lower()
        if term not in terms:
            terms.append(term)
    return terms


def stem(word: str) -> str:
    w = word.lower()
    if w.endswith("ing") and len(w) > 5:
        return w[:-3]
    if w.endswith("s") and len(w) > 4:
        return w[:-1]
    return w


def mentions(description: str, term: str) -> bool:
    if re.match(r"^[A-Z]{2,3}$", term):
        return bool(re.search(rf"\b{re.escape(term)}\b", description))
    base = re.sub(r"[^a-z0-9-]", "", stem(term))
    if not base:
        return False
    return bool(re.search(rf"\b{re.escape(base)}", description, re.IGNORECASE))


def award_relevance_score(requirement: str, doc_text: str) -> tuple[bool, int]:
    terms = requirement_terms(requirement)
    matched = [t for t in terms if mentions(doc_text, t)]
    return (len(matched) > 0, len(matched))


def format_doc(item: dict[str, Any]) -> str:
    parts = []
    if item.get("title"):
        parts.append(f"Title: {item['title']}")
    meta = []
    if item.get("agency"):
        meta.append(f"Agency: {item['agency']}")
    if item.get("naics"):
        meta.append(f"NAICS: {item['naics']}")
    if item.get("psc"):
        meta.append(f"PSC: {item['psc']}")
    if item.get("state"):
        meta.append(f"State: {item['state']}")
    if meta:
        parts.append(" | ".join(meta))
    desc = (item.get("description") or "").strip()
    if desc:
        parts.append(f"Description: {desc[:1200]}")
    return "\n".join(parts)


def load_set1() -> list[dict[str, Any]]:
    labels = json.loads((SET1_DIR / "labels.json").read_text("utf-8"))
    pool = json.loads((SET1_DIR / "pool.json").read_text("utf-8"))
    admitted = set(json.loads((SET1_DIR / "baseline-text-admitted.json").read_text("utf-8"))) if (SET1_DIR / "baseline-text-admitted.json").exists() else set()
    rows = []
    for rec in pool:
        k = rec["item"]
        if k not in labels:
            continue
        qid = k.split(":", 1)[0]
        rows.append(
            {
                "item": k,
                "qid": qid,
                "query": rec["intent"],
                "doc": format_doc(rec),
                "raw_text": f"{rec.get('title') or ''} {rec.get('description') or ''}",
                "label": bool(labels[k]),
                "baseline_text_admitted": k in admitted,
            }
        )
    return rows


def load_set2() -> list[dict[str, Any]]:
    labels = json.loads((SET2_DIR / "labels.json").read_text("utf-8"))
    raw = json.loads((SET2_DIR / "pool.json").read_text("utf-8"))
    pool = raw["pool"] if isinstance(raw, dict) else raw
    rows = []
    for rec in pool:
        k = rec["item"]
        if k not in labels:
            continue
        qid = k.split(":", 1)[0]
        rows.append(
            {
                "item": k,
                "qid": qid,
                "query": rec["intent"],
                "doc": format_doc(rec),
                "raw_text": f"{rec.get('title') or ''} {rec.get('description') or ''}",
                "label": bool(labels[k]),
            }
        )
    return rows


def ndcg_at_k(labels_sorted: list[int], k: int = 10) -> float:
    top = labels_sorted[:k]
    dcg = sum(rel / math.log2(i + 2) for i, rel in enumerate(top))
    ideal = sorted(labels_sorted, reverse=True)[:k]
    idcg = sum(rel / math.log2(i + 2) for i, rel in enumerate(ideal))
    return dcg / idcg if idcg > 0 else 1.0


def evaluate_scores(rows: list[dict[str, Any]], scores: list[float], lexical_hits: list[bool]) -> dict[str, Any]:
    y = [1 if r["label"] else 0 for r in rows]
    s = [float(x) for x in scores]
    roc = float(roc_auc_score(y, s))
    pr = float(average_precision_score(y, s))

    # Per-query NDCG@10 and Precision@10 (only queries that have at least 1 positive and 1 negative)
    by_q: dict[str, list[tuple[float, int]]] = defaultdict(list)
    for r, sc in zip(rows, s):
        by_q[r["qid"]].append((sc, 1 if r["label"] else 0))
    ndcgs = []
    p10s = []
    per_query = {}
    for qid, pairs in sorted(by_q.items()):
        n_pos = sum(lbl for _, lbl in pairs)
        if n_pos == 0 or n_pos == len(pairs):
            continue
        # Stable deterministic sort (higher score first)
        ordered = [lbl for _, lbl in sorted(pairs, key=lambda t: -t[0])]
        n10 = ndcg_at_k(ordered, 10)
        p10 = sum(ordered[:10]) / min(10, len(ordered))
        q_auc = float(roc_auc_score([lbl for _, lbl in pairs], [sc for sc, _ in pairs]))
        ndcgs.append(n10)
        p10s.append(p10)
        per_query[qid] = {"n": len(pairs), "pos": n_pos, "auc": round(q_auc, 4), "ndcg10": round(n10, 4), "p10": round(p10, 4)}

    # Hidden-relevance recovery: True items missed by lexical awardRelevance vs ALL False items
    hidden_y = []
    hidden_s = []
    n_hidden_pos = 0
    for r, sc, hit in zip(rows, s, lexical_hits):
        if r["label"] and not hit:
            hidden_y.append(1)
            hidden_s.append(sc)
            n_hidden_pos += 1
        elif not r["label"]:
            hidden_y.append(0)
            hidden_s.append(sc)
    hidden_auc = float(roc_auc_score(hidden_y, hidden_s)) if n_hidden_pos > 0 else None
    hidden_pr = float(average_precision_score(hidden_y, hidden_s)) if n_hidden_pos > 0 else None

    # Best F1 across scores (diagnostic upper bound only, NOT used for pass marks)
    best_f1 = 0.0
    best_prec = 0.0
    best_rec = 0.0
    order = sorted(zip(s, y), key=lambda t: -t[0])
    tp = 0
    total_pos = sum(y)
    for idx, (_, lbl) in enumerate(order, 1):
        tp += lbl
        prec = tp / idx
        rec = tp / total_pos if total_pos else 0.0
        f1 = 2 * prec * rec / (prec + rec) if (prec + rec) else 0.0
        if f1 > best_f1:
            best_f1, best_prec, best_rec = f1, prec, rec

    return {
        "n": len(rows),
        "n_pos": total_pos,
        "roc_auc": round(roc, 4),
        "pr_auc": round(pr, 4),
        "mean_ndcg10": round(float(np.mean(ndcgs)), 4) if ndcgs else None,
        "mean_p10": round(float(np.mean(p10s)), 4) if p10s else None,
        "hidden_missed_pos_count": n_hidden_pos,
        "hidden_recovery_roc_auc": round(hidden_auc, 4) if hidden_auc is not None else None,
        "hidden_recovery_pr_auc": round(hidden_pr, 4) if hidden_pr is not None else None,
        "oracle_best_f1": round(best_f1, 4),
        "oracle_best_prec": round(best_prec, 4),
        "oracle_best_rec": round(best_rec, 4),
        "per_query": per_query,
    }


def score_model(spec: dict[str, Any], set1: list[dict[str, Any]], set2: list[dict[str, Any]], device: str) -> tuple[list[float], list[float], float]:
    mid = spec["id"]
    print(f"\n[P7] Loading {mid} ({spec['kind']}) on {device}...", flush=True)
    t_load = time.perf_counter()
    if spec["kind"] == "cross_encoder":
        model = CrossEncoder(mid, device=device, max_length=spec.get("max_length", 512))
        print(f"[P7] Loaded in {time.perf_counter()-t_load:.1f}s", flush=True)

        def run_rows(rows: list[dict[str, Any]]) -> tuple[list[float], float]:
            pairs = [(r["query"], r["doc"]) for r in rows]
            t0 = time.perf_counter()
            preds = model.predict(pairs, batch_size=32, show_progress_bar=False)
            dt = time.perf_counter() - t0
            return [float(x) for x in preds], dt

        s1, dt1 = run_rows(set1)
        s2, dt2 = run_rows(set2)
    else:
        model = SentenceTransformer(mid, device=device)
        print(f"[P7] Loaded in {time.perf_counter()-t_load:.1f}s", flush=True)
        qpref = spec.get("query_prefix", "")
        dpref = spec.get("doc_prefix", "")

        def run_rows(rows: list[dict[str, Any]]) -> tuple[list[float], float]:
            t0 = time.perf_counter()
            unique_q = list({r["query"] for r in rows})
            q_embs = model.encode([qpref + q for q in unique_q], normalize_embeddings=True, batch_size=32, show_progress_bar=False)
            q_map = {q: emb for q, emb in zip(unique_q, q_embs)}
            d_embs = model.encode([dpref + r["doc"] for r in rows], normalize_embeddings=True, batch_size=32, show_progress_bar=False)
            scores = [float(np.dot(q_map[r["query"]], de)) for r, de in zip(rows, d_embs)]
            dt = time.perf_counter() - t0
            return scores, dt

        s1, dt1 = run_rows(set1)
        s2, dt2 = run_rows(set2)

    sec_per_50 = ((dt1 + dt2) / (len(set1) + len(set2))) * 50.0
    print(f"[P7] {mid}: Set1 {dt1:.2f}s, Set2 {dt2:.2f}s -> {sec_per_50:.3f}s per 50-item MRR batch", flush=True)
    if device == "mps":
        torch.mps.empty_cache()
    return s1, s2, round(sec_per_50, 4)


def inspect_vandenberg_mrr() -> dict[str, Any]:
    d = json.loads(VANDENBERG_PATH.read_text("utf-8"))
    req = d["requirement"]["title"]
    awards = d["history"].get("awards", [])
    titles = [a.get("title") or "" for a in awards]
    generic_ffp = sum(1 for t in titles if t.strip().upper() in ("", "FIRM FIXED PRICE", "FIXED PRICE", "NONE"))
    lex_hits = sum(1 for t in titles if award_relevance_score(req, t)[0])
    return {
        "requirement": req,
        "n_history_awards": len(awards),
        "generic_or_blank_titles": generic_ffp,
        "lexical_hits_on_titles": lex_hits,
        "sample_non_generic_titles": [t for t in titles if t.strip().upper() not in ("", "FIRM FIXED PRICE", "FIXED PRICE", "NONE")][:10],
    }


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    device = "mps" if torch.backends.mps.is_available() else "cpu"
    print(f"[P7] Torch {torch.__version__} · device={device}", flush=True)

    set1 = load_set1()
    set2 = load_set2()
    print(f"[P7] Loaded Set 1 (anyword): n={len(set1)} (pos={sum(r['label'] for r in set1)}), Set 2 (saved-search): n={len(set2)} (pos={sum(r['label'] for r in set2)})", flush=True)

    # 1. Production baseline: exact port of src/lib/mrr/award-relevance.ts
    lex1_res = [award_relevance_score(r["query"], r["raw_text"]) for r in set1]
    lex2_res = [award_relevance_score(r["query"], r["raw_text"]) for r in set2]
    lex1_hits = [x[0] for x in lex1_res]
    lex2_hits = [x[0] for x in lex2_res]
    lex1_cnt = [float(x[1]) for x in lex1_res]
    lex2_cnt = [float(x[1]) for x in lex2_res]

    results: dict[str, Any] = {
        "ran_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "cost_usd": 0.0,
        "device": device,
        "vandenberg_mrr_diagnostic": inspect_vandenberg_mrr(),
        "baselines": {
            "award_relevance_binary": {
                "set1_anyword": evaluate_scores(set1, [1.0 if h else 0.0 for h in lex1_hits], lex1_hits),
                "set2_saved_search": evaluate_scores(set2, [1.0 if h else 0.0 for h in lex2_hits], lex2_hits),
            },
            "award_relevance_term_count": {
                "set1_anyword": evaluate_scores(set1, lex1_cnt, lex1_hits),
                "set2_saved_search": evaluate_scores(set2, lex2_cnt, lex2_hits),
            },
            "set1_baseline_text_admitted": evaluate_scores(set1, [1.0 if r["baseline_text_admitted"] else 0.0 for r in set1], lex1_hits),
        },
        "models": {},
    }

    all_preds: dict[str, Any] = {
        "set1_items": [r["item"] for r in set1],
        "set1_labels": [r["label"] for r in set1],
        "set1_lex_hit": lex1_hits,
        "set2_items": [r["item"] for r in set2],
        "set2_labels": [r["label"] for r in set2],
        "set2_lex_hit": lex2_hits,
        "model_scores": {},
    }

    for spec in MODELS:
        s1, s2, sec50 = score_model(spec, set1, set2, device)
        m1 = evaluate_scores(set1, s1, lex1_hits)
        m2 = evaluate_scores(set2, s2, lex2_hits)
        results["models"][spec["id"]] = {
            "meta": spec,
            "sec_per_50_mrr_batch": sec50,
            "set1_anyword": m1,
            "set2_saved_search": m2,
        }
        all_preds["model_scores"][spec["id"]] = {"set1": [round(x, 5) for x in s1], "set2": [round(x, 5) for x in s2]}
        print(
            f"  => {spec['id']} | Set1 AUC={m1['roc_auc']} PR={m1['pr_auc']} NDCG10={m1['mean_ndcg10']} HiddenAUC={m1['hidden_recovery_roc_auc']} "
            f"| Set2 AUC={m2['roc_auc']} PR={m2['pr_auc']} NDCG10={m2['mean_ndcg10']} HiddenAUC={m2['hidden_recovery_roc_auc']} | {sec50}s/50",
            flush=True,
        )

    # Evaluate frozen pass marks (p7-plan.md)
    b1 = results["baselines"]["award_relevance_term_count"]["set1_anyword"]
    b2 = results["baselines"]["award_relevance_term_count"]["set2_saved_search"]

    def checks_for(mrec: dict[str, Any]) -> dict[str, bool]:
        m1 = mrec["set1_anyword"]
        m2 = mrec["set2_saved_search"]
        pm1 = (
            m1["roc_auc"] >= 0.85 and m1["pr_auc"] >= 0.65 and (m1["roc_auc"] - b1["roc_auc"]) >= 0.15
            and m2["roc_auc"] >= 0.85 and m2["pr_auc"] >= 0.65 and (m2["roc_auc"] - b2["roc_auc"]) >= 0.15
        )
        pm2 = (
            m1["mean_ndcg10"] >= 0.80 and (m1["mean_ndcg10"] - b1["mean_ndcg10"]) >= 0.15
            and m2["mean_ndcg10"] >= 0.80 and (m2["mean_ndcg10"] - b2["mean_ndcg10"]) >= 0.15
        )
        pm3 = (m1["hidden_recovery_roc_auc"] or 0.0) >= 0.80 and (m2["hidden_recovery_roc_auc"] or 0.0) >= 0.80
        pm4 = mrec["sec_per_50_mrr_batch"] <= 2.0
        return {"PM1_global_auc_pr": pm1, "PM2_ndcg10": pm2, "PM3_hidden_recovery": pm3, "PM4_latency": pm4}

    per_model_pm = {mid: checks_for(mrec) for mid, mrec in results["models"].items()}
    any_all_pass = any(all(v.values()) for v in per_model_pm.values())
    pure_pass_pm1_pm2 = any(
        per_model_pm[mid]["PM1_global_auc_pr"] and per_model_pm[mid]["PM2_ndcg10"]
        for mid, mrec in results["models"].items()
        if mrec["meta"]["pure_us_eu_lineage"]
    )
    results["pass_marks"] = {
        "per_model": per_model_pm,
        "any_model_passes_PM1_to_PM4": any_all_pass,
        "PM5_pure_us_eu_passes_PM1_and_PM2": pure_pass_pm1_pm2,
        "overall_P7_pass": any_all_pass and pure_pass_pm1_pm2,
    }

    (OUT_DIR / "results.json").write_text(json.dumps(results, indent=2), "utf-8")
    (OUT_DIR / "predictions.json").write_text(json.dumps(all_preds), "utf-8")
    print("\n=== P7 PASS MARKS ===")
    print(json.dumps(results["pass_marks"], indent=2))


if __name__ == "__main__":
    main()
