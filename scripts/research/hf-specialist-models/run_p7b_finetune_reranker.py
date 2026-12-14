#!/usr/bin/env python3
"""
P7b Benchmark (Rung 2): Fine-Tune Pure-US Cross-Encoders (33M MiniLM-L12 & 110M ELECTRA)
on Leak-Proof Set 1 (anyword minus overlapping notices) -> Score STRICTLY BLIND on Set 2 (saved-search).

Frozen plan: docs/research/hf-specialist-models/p7b-plan.md
100% offline local Apple M5 Pro MPS, $0.00 spend, zero test-set tuning.
"""

from __future__ import annotations

import json
import math
import random
import time
from collections import defaultdict
from pathlib import Path
from typing import Any

import numpy as np
import torch
from sklearn.metrics import average_precision_score, roc_auc_score
from torch.utils.data import DataLoader, Dataset
from transformers import AutoModelForSequenceClassification, AutoTokenizer, get_linear_schedule_with_warmup

REPO_ROOT = Path(__file__).resolve().parents[3]
SET1_DIR = REPO_ROOT / "tests/fixtures/anyword-matching-2026-11-14"
SET2_DIR = REPO_ROOT / "tests/fixtures/saved-search-relevance-2026-11-14"
P7_RESULTS = REPO_ROOT / "docs/benchmarks/runs/2026-12-14/hf-p7-mrr-relevance/results.json"
OUT_DIR = REPO_ROOT / "docs/benchmarks/runs/2026-12-14/hf-p7b-finetune-reranker"

OVERLAPPING_INTENTS_IN_SET2 = {"hvac", "novice_ac", "novice_nurses"}

MODELS = [
    {
        "id": "cross-encoder/ms-marco-MiniLM-L12-v2",
        "short": "minilm-l12-33m",
        "base": "microsoft/MiniLM-L12-H384-uncased (US)",
        "license": "Apache-2.0",
    },
    {
        "id": "cross-encoder/ms-marco-electra-base",
        "short": "electra-base-110m",
        "base": "google/electra-base-discriminator (US)",
        "license": "Apache-2.0",
    },
]

# Fixed training recipe from frozen p7b-plan.md
EPOCHS = 3
BATCH_SIZE = 16
LR = 2e-5
WEIGHT_DECAY = 0.01
MAX_LEN = 512
PRIMARY_SEED = 42
STABILITY_SEEDS = [42, 43, 44]


def set_seed(seed: int) -> None:
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)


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


def load_sets() -> tuple[list[dict[str, Any]], list[dict[str, Any]], int]:
    l2 = json.loads((SET2_DIR / "labels.json").read_text("utf-8"))
    raw2 = json.loads((SET2_DIR / "pool.json").read_text("utf-8"))
    pool2 = raw2["pool"] if isinstance(raw2, dict) else raw2
    test_rows = []
    test_notice_ids = set()
    for rec in pool2:
        k = rec["item"]
        if k not in l2:
            continue
        qid, nid = k.split(":", 1)
        test_notice_ids.add(nid)
        test_rows.append(
            {
                "item": k,
                "qid": qid,
                "notice_id": nid,
                "query": rec["intent"],
                "doc": format_doc(rec),
                "label": 1 if l2[k] else 0,
            }
        )

    l1 = json.loads((SET1_DIR / "labels.json").read_text("utf-8"))
    pool1 = json.loads((SET1_DIR / "pool.json").read_text("utf-8"))
    train_rows = []
    dropped_overlap = 0
    for rec in pool1:
        k = rec["item"]
        if k not in l1:
            continue
        qid, nid = k.split(":", 1)
        if nid in test_notice_ids:
            dropped_overlap += 1
            continue
        train_rows.append(
            {
                "item": k,
                "qid": qid,
                "notice_id": nid,
                "query": rec["intent"],
                "doc": format_doc(rec),
                "label": 1 if l1[k] else 0,
            }
        )

    # PM4 hard leakage assert
    train_notice_ids = {r["notice_id"] for r in train_rows}
    assert len(train_notice_ids & test_notice_ids) == 0, "LEAKAGE DETECTED between train and test notice IDs!"
    return train_rows, test_rows, dropped_overlap


class PairDataset(Dataset):
    def __init__(self, rows: list[dict[str, Any]]):
        self.rows = rows

    def __len__(self) -> int:
        return len(self.rows)

    def __getitem__(self, idx: int) -> dict[str, Any]:
        return self.rows[idx]


def ndcg_at_k(labels_sorted: list[int], k: int = 10) -> float:
    top = labels_sorted[:k]
    dcg = sum(rel / math.log2(i + 2) for i, rel in enumerate(top))
    ideal = sorted(labels_sorted, reverse=True)[:k]
    idcg = sum(rel / math.log2(i + 2) for i, rel in enumerate(ideal))
    return dcg / idcg if idcg > 0 else 1.0


def evaluate_predictions(rows: list[dict[str, Any]], scores: list[float]) -> dict[str, Any]:
    y = [r["label"] for r in rows]
    s = [float(x) for x in scores]
    roc = float(roc_auc_score(y, s))
    pr = float(average_precision_score(y, s))

    by_q: dict[str, list[tuple[float, int]]] = defaultdict(list)
    for r, sc in zip(rows, s):
        by_q[r["qid"]].append((sc, r["label"]))
    ndcgs = []
    per_q = {}
    for qid, pairs in sorted(by_q.items()):
        n_pos = sum(lbl for _, lbl in pairs)
        if n_pos == 0 or n_pos == len(pairs):
            continue
        ordered = [lbl for _, lbl in sorted(pairs, key=lambda t: -t[0])]
        n10 = ndcg_at_k(ordered, 10)
        q_auc = float(roc_auc_score([lbl for _, lbl in pairs], [sc for sc, _ in pairs]))
        ndcgs.append(n10)
        per_q[qid] = {"n": len(pairs), "pos": n_pos, "auc": round(q_auc, 4), "ndcg10": round(n10, 4)}
    return {
        "n": len(rows),
        "n_pos": sum(y),
        "roc_auc": round(roc, 4),
        "pr_auc": round(pr, 4),
        "mean_ndcg10": round(float(np.mean(ndcgs)), 4) if ndcgs else None,
        "per_query": per_q,
    }


def predict_logits(model: Any, tokenizer: Any, rows: list[dict[str, Any]], device: str, batch_size: int = 32) -> tuple[list[float], float]:
    model.eval()
    scores: list[float] = []
    t0 = time.perf_counter()
    with torch.no_grad():
        for i in range(0, len(rows), batch_size):
            batch = rows[i : i + batch_size]
            enc = tokenizer(
                [r["query"] for r in batch],
                [r["doc"] for r in batch],
                padding=True,
                truncation=True,
                max_length=MAX_LEN,
                return_tensors="pt",
            ).to(device)
            logits = model(**enc).logits.squeeze(-1)
            if logits.ndim == 0:
                scores.append(float(logits.item()))
            else:
                scores.extend(float(x) for x in logits.detach().cpu().tolist())
    dt = time.perf_counter() - t0
    return scores, dt


def train_and_eval_one(
    model_id: str,
    train_rows: list[dict[str, Any]],
    test_rows: list[dict[str, Any]],
    unseen_mask: list[bool],
    device: str,
    seed: int,
) -> dict[str, Any]:
    set_seed(seed)
    tokenizer = AutoTokenizer.from_pretrained(model_id)
    model = AutoModelForSequenceClassification.from_pretrained(model_id).to(device)

    # Zero-shot score on exact same code path (verify parity with P7!)
    zs_scores, zs_dt = predict_logits(model, tokenizer, test_rows, device)

    # Train (fixed 3 epochs, BCEWithLogitsLoss with train-only pos_weight)
    n_pos = sum(r["label"] for r in train_rows)
    n_neg = len(train_rows) - n_pos
    pos_weight = torch.tensor([n_neg / max(1, n_pos)], dtype=torch.float32, device=device)
    loss_fn = torch.nn.BCEWithLogitsLoss(pos_weight=pos_weight)

    def collate(batch: list[dict[str, Any]]) -> tuple[dict[str, torch.Tensor], torch.Tensor]:
        enc = tokenizer(
            [r["query"] for r in batch],
            [r["doc"] for r in batch],
            padding=True,
            truncation=True,
            max_length=MAX_LEN,
            return_tensors="pt",
        )
        labels = torch.tensor([float(r["label"]) for r in batch], dtype=torch.float32)
        return enc, labels

    g = torch.Generator()
    g.manual_seed(seed)
    loader = DataLoader(PairDataset(train_rows), batch_size=BATCH_SIZE, shuffle=True, collate_fn=collate, generator=g)

    optimizer = torch.optim.AdamW(model.parameters(), lr=LR, weight_decay=WEIGHT_DECAY)
    total_steps = len(loader) * EPOCHS
    scheduler = get_linear_schedule_with_warmup(optimizer, int(0.1 * total_steps), total_steps)

    t_train = time.perf_counter()
    epoch_losses = []
    model.train()
    for ep in range(1, EPOCHS + 1):
        tot_loss = 0.0
        for enc, labels in loader:
            enc = {k: v.to(device) for k, v in enc.items()}
            labels = labels.to(device)
            optimizer.zero_grad()
            logits = model(**enc).logits.squeeze(-1)
            loss = loss_fn(logits, labels)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            optimizer.step()
            scheduler.step()
            tot_loss += float(loss.item())
        epoch_losses.append(round(tot_loss / len(loader), 4))
    train_s = round(time.perf_counter() - t_train, 2)

    # Blind test evaluation (final epoch-3 checkpoint, zero test-set selection)
    ft_scores, ft_dt = predict_logits(model, tokenizer, test_rows, device)
    sec_per_50 = round((ft_dt / len(test_rows)) * 50.0, 4)

    unseen_rows = [r for r, m in zip(test_rows, unseen_mask) if m]
    zs_unseen = [s for s, m in zip(zs_scores, unseen_mask) if m]
    ft_unseen = [s for s, m in zip(ft_scores, unseen_mask) if m]

    if device == "mps":
        torch.mps.empty_cache()

    return {
        "seed": seed,
        "train_seconds": train_s,
        "epoch_losses": epoch_losses,
        "sec_per_50_mrr_batch": sec_per_50,
        "zero_shot_all_437": evaluate_predictions(test_rows, zs_scores),
        "finetuned_all_437": evaluate_predictions(test_rows, ft_scores),
        "zero_shot_unseen_intents": evaluate_predictions(unseen_rows, zs_unseen),
        "finetuned_unseen_intents": evaluate_predictions(unseen_rows, ft_unseen),
        "ft_scores": [round(x, 5) for x in ft_scores],
    }


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    device = "mps" if torch.backends.mps.is_available() else "cpu"
    train_rows, test_rows, dropped = load_sets()
    unseen_mask = [r["qid"] not in OVERLAPPING_INTENTS_IN_SET2 for r in test_rows]
    print(
        f"[P7b] device={device} | train={len(train_rows)} (pos={sum(r['label'] for r in train_rows)}, dropped_overlap={dropped}) "
        f"| blind test={len(test_rows)} (pos={sum(r['label'] for r in test_rows)}, unseen_intent_rows={sum(unseen_mask)})",
        flush=True,
    )

    p7 = json.loads(P7_RESULTS.read_text("utf-8"))
    ettin400_ref = p7["models"]["cross-encoder/ettin-reranker-400m-v1"]["set2_saved_search"]
    lex_ref = p7["baselines"]["award_relevance_term_count"]["set2_saved_search"]

    summary: dict[str, Any] = {
        "ran_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "cost_usd": 0.0,
        "device": device,
        "split": {
            "train_rows": len(train_rows),
            "train_pos": sum(r["label"] for r in train_rows),
            "dropped_overlapping_notices_from_train": dropped,
            "test_rows": len(test_rows),
            "test_pos": sum(r["label"] for r in test_rows),
            "test_unseen_intent_rows": sum(unseen_mask),
            "test_unseen_intent_pos": sum(r["label"] for r, m in zip(test_rows, unseen_mask) if m),
            "zero_notice_overlap_verified": True,
        },
        "recipe": {"epochs": EPOCHS, "batch_size": BATCH_SIZE, "lr": LR, "weight_decay": WEIGHT_DECAY, "primary_seed": PRIMARY_SEED},
        "references_set2": {
            "award_relevance_term_count": {"roc_auc": lex_ref["roc_auc"], "pr_auc": lex_ref["pr_auc"], "mean_ndcg10": lex_ref["mean_ndcg10"]},
            "ettin_reranker_400m_v1_zero_shot": {"roc_auc": ettin400_ref["roc_auc"], "pr_auc": ettin400_ref["pr_auc"], "mean_ndcg10": ettin400_ref["mean_ndcg10"]},
        },
        "models": {},
    }
    preds_out: dict[str, Any] = {"test_items": [r["item"] for r in test_rows], "test_labels": [r["label"] for r in test_rows], "models": {}}

    per_model_pm: dict[str, Any] = {}
    for spec in MODELS:
        mid = spec["id"]
        print(f"\n[P7b] Training & evaluating {mid} (seeds {STABILITY_SEEDS})...", flush=True)
        seed_runs = []
        for s in STABILITY_SEEDS:
            run = train_and_eval_one(mid, train_rows, test_rows, unseen_mask, device, s)
            ft = run["finetuned_all_437"]
            zs = run["zero_shot_all_437"]
            ft_u = run["finetuned_unseen_intents"]
            zs_u = run["zero_shot_unseen_intents"]
            print(
                f"  seed={s} ({run['train_seconds']}s train, {run['sec_per_50_mrr_batch']}s/50): "
                f"ALL437 AUC {zs['roc_auc']}->{ft['roc_auc']} PR {zs['pr_auc']}->{ft['pr_auc']} N10 {zs['mean_ndcg10']}->{ft['mean_ndcg10']} | "
                f"UNSEEN AUC {zs_u['roc_auc']}->{ft_u['roc_auc']} PR {zs_u['pr_auc']}->{ft_u['pr_auc']}",
                flush=True,
            )
            if s == PRIMARY_SEED:
                preds_out["models"][mid] = run["ft_scores"]
            del run["ft_scores"]
            seed_runs.append(run)

        primary = seed_runs[0]
        zs, ft = primary["zero_shot_all_437"], primary["finetuned_all_437"]
        zs_u, ft_u = primary["zero_shot_unseen_intents"], primary["finetuned_unseen_intents"]

        pm1 = (ft["roc_auc"] - zs["roc_auc"]) >= 0.03 and (ft["pr_auc"] - zs["pr_auc"]) >= 0.05
        pm2 = ft_u["roc_auc"] > zs_u["roc_auc"] and ft_u["pr_auc"] > zs_u["pr_auc"]
        pm3 = (
            ft["roc_auc"] > ettin400_ref["roc_auc"]
            and ft["pr_auc"] > ettin400_ref["pr_auc"]
            and ft["mean_ndcg10"] >= ettin400_ref["mean_ndcg10"]
            and primary["sec_per_50_mrr_batch"] <= 1.0
        )
        per_model_pm[mid] = {
            "PM1_beats_own_zeroshot_by_margin": pm1,
            "PM2_generalizes_unseen_intents": pm2,
            "PM3_beats_400m_distilled_and_fast": pm3,
            "PM4_zero_leakage": True,
            "all_pass": pm1 and pm2 and pm3,
            "delta_all437_auc": round(ft["roc_auc"] - zs["roc_auc"], 4),
            "delta_all437_pr": round(ft["pr_auc"] - zs["pr_auc"], 4),
            "delta_unseen_auc": round(ft_u["roc_auc"] - zs_u["roc_auc"], 4),
            "delta_unseen_pr": round(ft_u["pr_auc"] - zs_u["pr_auc"], 4),
        }

        summary["models"][mid] = {
            "meta": spec,
            "primary_seed42": primary,
            "stability_aucs_all437": [r["finetuned_all_437"]["roc_auc"] for r in seed_runs],
            "stability_prs_all437": [r["finetuned_all_437"]["pr_auc"] for r in seed_runs],
            "stability_aucs_unseen": [r["finetuned_unseen_intents"]["roc_auc"] for r in seed_runs],
        }

    summary["pass_marks"] = {
        "per_model": per_model_pm,
        "overall_P7b_pass": any(v["all_pass"] for v in per_model_pm.values()),
    }
    (OUT_DIR / "results.json").write_text(json.dumps(summary, indent=2), "utf-8")
    (OUT_DIR / "predictions.json").write_text(json.dumps(preds_out), "utf-8")
    print("\n=== P7b PASS MARKS ===")
    print(json.dumps(summary["pass_marks"], indent=2))


if __name__ == "__main__":
    main()
