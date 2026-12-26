"""P3 Arm 3: TF-IDF -> Multinomial Logistic Regression (one NAICS model, one PSC model).

Trains two completely independent linear multinomial logistic regression models (zero shared
weights) over ALL 42.4M FY2018-2025 contract awards using PyTorch EmbeddingBag on Apple M4 Max
MPS (exact sparse TF-IDF linear dot product + softmax cross-entropy with AdamW + L2 decay).

Features:
- Sublinear TF-IDF (1 + log(tf)) * smooth IDF, L2-normalized per document.
- Word unigrams + bigrams on `description` only (drops pure >=5-digit order IDs like 4545748978).
- Keeps up to 70k unigrams (df >= 15) + top bigrams up to V=120,000 total features.
- Keeps all NAICS/PSC codes with >= 5 training awards (rarer/unseen codes -> unknown, never alarm).
- Checkpoints vocab and each epoch atomically outside the repo.
- Evaluates DEV sets ONLY (`labels.json` + `fresh-labels.json`); blind sets are never read here.
"""

import argparse
import concurrent.futures
import json
import math
import os
import queue
import re
import threading
import time
from collections import Counter
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np
import pyarrow.parquet as pq
import torch
import torch.nn as nn
import torch.nn.functional as F

TOKEN_RE = re.compile(r"[a-z0-9]{2,}")


def extract_features(desc: str) -> List[str]:
    if not desc:
        return []
    raw = TOKEN_RE.findall(desc.lower())
    # Drop pure >=5-digit numeric order/document IDs (e.g., DLA 10-digit prefixes '4545748978!...')
    uni = [t for t in raw if not (len(t) >= 5 and t.isdigit())]
    if not uni:
        return []
    if len(uni) == 1:
        return uni
    # Cap extremely long descriptions to first 128 tokens for bounded latency & memory
    if len(uni) > 128:
        uni = uni[:128]
    feats = list(uni)
    for i in range(len(uni) - 1):
        feats.append(f"{uni[i]} {uni[i+1]}")
    return feats


def _count_worker(args: Tuple[str, List[int]]) -> Tuple[Counter, Counter, Counter, Counter, int]:
    parquet_path, rg_indices = args
    pf = pq.ParquetFile(parquet_path)
    uni_df: Counter = Counter()
    bi_df: Counter = Counter()
    naics_c: Counter = Counter()
    psc_c: Counter = Counter()
    n_rows = 0
    for rg in rg_indices:
        tbl = pf.read_row_group(rg, columns=["description", "naics_code", "psc_code"])
        descs = tbl.column("description").to_pylist()
        naics_list = tbl.column("naics_code").to_pylist()
        psc_list = tbl.column("psc_code").to_pylist()
        n_rows += len(descs)
        for d, nc, pc in zip(descs, naics_list, psc_list):
            if nc:
                naics_c[nc] += 1
            if pc:
                psc_c[pc] += 1
            if not d:
                continue
            raw = TOKEN_RE.findall(d.lower())
            uni = [t for t in raw if not (len(t) >= 5 and t.isdigit())]
            if not uni:
                continue
            if len(uni) > 128:
                uni = uni[:128]
            seen_u = set(uni)
            for u in seen_u:
                uni_df[u] += 1
            if len(uni) > 1:
                seen_b = {f"{uni[i]} {uni[i+1]}" for i in range(len(uni) - 1)}
                for b in seen_b:
                    bi_df[b] += 1
    # Prune singletons within each worker shard to keep IPC small
    uni_df = Counter({k: v for k, v in uni_df.items() if v >= 2})
    bi_df = Counter({k: v for k, v in bi_df.items() if v >= 3})
    return uni_df, bi_df, naics_c, psc_c, n_rows


def build_vocab_and_classes(
    parquet_path: Path,
    out_path: Path,
    max_unigrams: int = 70_000,
    max_vocab: int = 120_000,
    min_df_uni: int = 15,
    min_df_bi: int = 30,
    min_class_count: int = 5,
    workers: int = 8,
) -> Dict:
    if out_path.exists():
        print(f"Loading cached vocab/classes from {out_path}", flush=True)
        return torch.load(out_path, weights_only=False)

    t0 = time.time()
    pf = pq.ParquetFile(parquet_path)
    n_rg = pf.num_row_groups
    shards = [list(range(i, n_rg, workers)) for i in range(workers)]
    print(f"Pass 1: scanning {pf.metadata.num_rows:,} rows across {n_rg} row groups ({workers} workers)...", flush=True)

    uni_df: Counter = Counter()
    bi_df: Counter = Counter()
    naics_c: Counter = Counter()
    psc_c: Counter = Counter()
    total_rows = 0

    with concurrent.futures.ProcessPoolExecutor(max_workers=workers) as ex:
        futs = [ex.submit(_count_worker, (str(parquet_path), s)) for s in shards]
        for idx, fut in enumerate(concurrent.futures.as_completed(futs), 1):
            u, b, nc, pc, nr = fut.result()
            uni_df.update(u)
            bi_df.update(b)
            naics_c.update(nc)
            psc_c.update(pc)
            total_rows += nr
            print(f"  shard {idx}/{workers} merged ({total_rows:,} rows, {time.time() - t0:.1f}s)", flush=True)

    # Select vocabulary
    kept_uni = [(k, v) for k, v in uni_df.most_common() if v >= min_df_uni][:max_unigrams]
    rem = max_vocab - len(kept_uni)
    kept_bi = [(k, v) for k, v in bi_df.most_common() if v >= min_df_bi][:rem]
    vocab_items = kept_uni + kept_bi
    vocab = {tok: i for i, (tok, _) in enumerate(vocab_items)}
    idf = np.array(
        [math.log((1.0 + total_rows) / (1.0 + df)) + 1.0 for _, df in vocab_items],
        dtype=np.float32,
    )

    naics_classes = sorted([k for k, v in naics_c.items() if v >= min_class_count])
    psc_classes = sorted([k for k, v in psc_c.items() if v >= min_class_count])
    naics_to_id = {c: i for i, c in enumerate(naics_classes)}
    psc_to_id = {c: i for i, c in enumerate(psc_classes)}

    dt = time.time() - t0
    meta = {
        "total_rows": total_rows,
        "vocab": vocab,
        "idf": idf,
        "n_unigrams": len(kept_uni),
        "n_bigrams": len(kept_bi),
        "naics_classes": naics_classes,
        "psc_classes": psc_classes,
        "naics_to_id": naics_to_id,
        "psc_to_id": psc_to_id,
        "naics_counts": dict(naics_c),
        "psc_counts": dict(psc_c),
        "min_class_count": min_class_count,
        "vocab_build_seconds": round(dt, 2),
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = out_path.with_suffix(".pt.tmp")
    torch.save(meta, tmp)
    tmp.replace(out_path)
    print(
        f"Pass 1 DONE in {dt:.1f}s | vocab={len(vocab):,} ({len(kept_uni):,} uni + {len(kept_bi):,} bi) | "
        f"NAICS classes={len(naics_classes):,} | PSC classes={len(psc_classes):,}",
        flush=True,
    )
    return meta


def encode_batch_tfidf(
    descs: List[str],
    vocab: Dict[str, int],
    idf: np.ndarray,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Encode a list of descriptions into CSR-like (indices, offsets, weights, nnz_per_doc)."""
    all_idx: List[int] = []
    all_w: List[float] = []
    offsets: List[int] = []
    nnz_counts: List[int] = []

    vocab_get = vocab.get
    for d in descs:
        offsets.append(len(all_idx))
        if not d:
            nnz_counts.append(0)
            continue
        raw = TOKEN_RE.findall(d.lower())
        uni = [t for t in raw if not (len(t) >= 5 and t.isdigit())]
        if not uni:
            nnz_counts.append(0)
            continue
        if len(uni) > 128:
            uni = uni[:128]
        tf: Dict[int, int] = {}
        for u in uni:
            tid = vocab_get(u)
            if tid is not None:
                tf[tid] = tf.get(tid, 0) + 1
        if len(uni) > 1:
            for i in range(len(uni) - 1):
                tid = vocab_get(f"{uni[i]} {uni[i+1]}")
                if tid is not None:
                    tf[tid] = tf.get(tid, 0) + 1
        if not tf:
            nnz_counts.append(0)
            continue
        # Sublinear TF * IDF, L2 normalized
        ids_local = list(tf.keys())
        ws_local = [(1.0 + math.log(c)) * float(idf[tid]) for tid, c in tf.items()]
        norm = math.sqrt(sum(w * w for w in ws_local))
        if norm > 0.0:
            inv = 1.0 / norm
            ws_local = [w * inv for w in ws_local]
        all_idx.extend(ids_local)
        all_w.extend(ws_local)
        nnz_counts.append(len(ids_local))

    return (
        np.array(all_idx, dtype=np.int64),
        np.array(offsets, dtype=np.int64),
        np.array(all_w, dtype=np.float32),
        np.array(nnz_counts, dtype=np.int32),
    )


class LinearTfidfClassifier(nn.Module):
    """Exact multinomial logistic regression over sparse TF-IDF inputs via EmbeddingBag."""

    def __init__(self, vocab_size: int, num_classes: int):
        super().__init__()
        self.weight = nn.EmbeddingBag(vocab_size, num_classes, mode="sum", sparse=False)
        nn.init.zeros_(self.weight.weight)
        self.bias = nn.Parameter(torch.zeros(num_classes))

    def forward(self, indices: torch.Tensor, offsets: torch.Tensor, weights: torch.Tensor) -> torch.Tensor:
        return self.weight(indices, offsets, per_sample_weights=weights) + self.bias


def chunk_producer(
    parquet_path: str,
    rg_order: List[int],
    chunk_rgs: int,
    batch_size: int,
    vocab: Dict[str, int],
    idf: np.ndarray,
    naics_to_id: Dict[str, int],
    psc_to_id: Dict[str, int],
    seed: int,
    q: queue.Queue,
) -> None:
    pf = pq.ParquetFile(parquet_path)
    rng = np.random.default_rng(seed)
    n_get = naics_to_id.get
    p_get = psc_to_id.get

    for start in range(0, len(rg_order), chunk_rgs):
        rgs = rg_order[start : start + chunk_rgs]
        tbl = pf.read_row_groups(rgs, columns=["description", "naics_code", "psc_code"])
        descs = tbl.column("description").to_pylist()
        naics_list = tbl.column("naics_code").to_pylist()
        psc_list = tbl.column("psc_code").to_pylist()
        n = len(descs)
        perm = rng.permutation(n)

        for b0 in range(0, n, batch_size):
            b_idx = perm[b0 : b0 + batch_size]
            b_descs = [descs[i] for i in b_idx]
            b_yn = np.array([n_get(naics_list[i], -100) for i in b_idx], dtype=np.int64)
            b_yp = np.array([p_get(psc_list[i], -100) for i in b_idx], dtype=np.int64)
            idx, off, w, nnz = encode_batch_tfidf(b_descs, vocab, idf)
            if len(idx) == 0:
                continue
            q.put((idx, off, w, b_yn, b_yp))
    q.put(None)


def train_models(
    parquet_path: Path,
    meta: Dict,
    out_dir: Path,
    epochs: int = 2,
    batch_size: int = 8192,
    chunk_rgs: int = 64,
    lr: float = 1e-2,
    weight_decay: float = 1e-6,
) -> Tuple[LinearTfidfClassifier, LinearTfidfClassifier, Dict]:
    final_ckpt = out_dir / f"arm3_epoch{epochs}.pt"
    if final_ckpt.exists():
        print(f"Loading existing trained Arm 3 checkpoint {final_ckpt}", flush=True)
        ck = torch.load(final_ckpt, map_location="cpu", weights_only=False)
        m_naics = LinearTfidfClassifier(len(meta["vocab"]), len(meta["naics_classes"]))
        m_psc = LinearTfidfClassifier(len(meta["vocab"]), len(meta["psc_classes"]))
        m_naics.weight.weight.data.copy_(ck["naics_weight"].float())
        m_naics.bias.data.copy_(ck["naics_bias"].float())
        m_psc.weight.weight.data.copy_(ck["psc_weight"].float())
        m_psc.bias.data.copy_(ck["psc_bias"].float())
        return m_naics, m_psc, ck["train_meta"]

    device = torch.device("mps" if torch.backends.mps.is_available() else "cpu")
    print(f"Training Arm 3 linear models on device={device} | epochs={epochs} | B={batch_size} | lr={lr}", flush=True)

    V = len(meta["vocab"])
    C_n = len(meta["naics_classes"])
    C_p = len(meta["psc_classes"])

    m_naics = LinearTfidfClassifier(V, C_n).to(device)
    m_psc = LinearTfidfClassifier(V, C_p).to(device)
    opt_n = torch.optim.AdamW(m_naics.parameters(), lr=lr, weight_decay=weight_decay, eps=1e-6)
    opt_p = torch.optim.AdamW(m_psc.parameters(), lr=lr, weight_decay=weight_decay, eps=1e-6)

    pf = pq.ParquetFile(parquet_path)
    n_rg = pf.num_row_groups
    est_steps = math.ceil(meta["total_rows"] / batch_size) * epochs
    sched_n = torch.optim.lr_scheduler.CosineAnnealingLR(opt_n, T_max=est_steps, eta_min=lr * 0.02)
    sched_p = torch.optim.lr_scheduler.CosineAnnealingLR(opt_p, T_max=est_steps, eta_min=lr * 0.02)

    t_train0 = time.time()
    global_step = 0
    epoch_logs = []

    for ep in range(1, epochs + 1):
        t_ep0 = time.time()
        rng = np.random.default_rng(42 + ep)
        rg_order = rng.permutation(n_rg).tolist()
        q: queue.Queue = queue.Queue(maxsize=8)
        prod = threading.Thread(
            target=chunk_producer,
            args=(
                str(parquet_path),
                rg_order,
                chunk_rgs,
                batch_size,
                meta["vocab"],
                meta["idf"],
                meta["naics_to_id"],
                meta["psc_to_id"],
                1000 + ep,
                q,
            ),
            daemon=True,
        )
        prod.start()

        ep_rows = 0
        win_loss_n = 0.0
        win_loss_p = 0.0
        win_acc1_n = 0
        win_acc1_p = 0
        win_n_valid = 0
        win_p_valid = 0
        win_steps = 0

        while True:
            item = q.get()
            if item is None:
                break
            idx_np, off_np, w_np, yn_np, yp_np = item
            idx_t = torch.from_numpy(idx_np).to(device)
            off_t = torch.from_numpy(off_np).to(device)
            w_t = torch.from_numpy(w_np).to(device)
            yn_t = torch.from_numpy(yn_np).to(device)
            yp_t = torch.from_numpy(yp_np).to(device)

            # NAICS step (independent model)
            opt_n.zero_grad(set_to_none=True)
            logits_n = m_naics(idx_t, off_t, w_t)
            loss_n = F.cross_entropy(logits_n, yn_t, ignore_index=-100)
            loss_n.backward()
            opt_n.step()
            sched_n.step()

            # PSC step (independent model)
            opt_p.zero_grad(set_to_none=True)
            logits_p = m_psc(idx_t, off_t, w_t)
            loss_p = F.cross_entropy(logits_p, yp_t, ignore_index=-100)
            loss_p.backward()
            opt_p.step()
            sched_p.step()

            global_step += 1
            ep_rows += len(yn_np)
            win_steps += 1
            win_loss_n += float(loss_n.item())
            win_loss_p += float(loss_p.item())

            with torch.no_grad():
                mask_n = yn_t >= 0
                if mask_n.any():
                    pred_n = logits_n.argmax(dim=1)
                    win_acc1_n += int((pred_n[mask_n] == yn_t[mask_n]).sum().item())
                    win_n_valid += int(mask_n.sum().item())
                mask_p = yp_t >= 0
                if mask_p.any():
                    pred_p = logits_p.argmax(dim=1)
                    win_acc1_p += int((pred_p[mask_p] == yp_t[mask_p]).sum().item())
                    win_p_valid += int(mask_p.sum().item())

            if global_step % 500 == 0:
                if device.type == "mps":
                    torch.mps.synchronize()
                elapsed = time.time() - t_ep0
                print(
                    f"  ep {ep}/{epochs} step {global_step:,} | rows={ep_rows:,} ({ep_rows/elapsed:,.0f}/s) | "
                    f"loss_n={win_loss_n/win_steps:.4f} acc1_n={win_acc1_n/max(1,win_n_valid):.3f} | "
                    f"loss_p={win_loss_p/win_steps:.4f} acc1_p={win_acc1_p/max(1,win_p_valid):.3f} | "
                    f"lr={sched_n.get_last_lr()[0]:.5f}",
                    flush=True,
                )
                win_loss_n = win_loss_p = 0.0
                win_acc1_n = win_acc1_p = win_n_valid = win_p_valid = win_steps = 0

        prod.join()
        if device.type == "mps":
            torch.mps.synchronize()
        ep_sec = time.time() - t_ep0
        epoch_logs.append({"epoch": ep, "rows": ep_rows, "seconds": round(ep_sec, 2)})
        print(f"Epoch {ep}/{epochs} finished in {ep_sec:.1f}s ({ep_rows:,} rows)", flush=True)

        # Save atomic fp16 checkpoint (keeps disk usage ~850 MB per ckpt; overwrite prev epoch if needed)
        ckpt_path = out_dir / f"arm3_epoch{ep}.pt"
        train_meta = {
            "epochs_completed": ep,
            "batch_size": batch_size,
            "lr": lr,
            "weight_decay": weight_decay,
            "vocab_size": V,
            "n_naics_classes": C_n,
            "n_psc_classes": C_p,
            "total_rows_per_epoch": ep_rows,
            "vocab_build_seconds": meta["vocab_build_seconds"],
            "train_seconds": round(time.time() - t_train0, 2),
            "total_seconds": round(meta["vocab_build_seconds"] + (time.time() - t_train0), 2),
            "epoch_logs": epoch_logs,
            "device": str(device),
        }
        tmp = ckpt_path.with_suffix(".pt.tmp")
        torch.save(
            {
                "naics_weight": m_naics.weight.weight.detach().cpu().half(),
                "naics_bias": m_naics.bias.detach().cpu().float(),
                "psc_weight": m_psc.weight.weight.detach().cpu().half(),
                "psc_bias": m_psc.bias.detach().cpu().float(),
                "train_meta": train_meta,
            },
            tmp,
        )
        tmp.replace(ckpt_path)
        # Keep disk tidy: delete earlier epoch checkpoint once newer epoch is safely saved
        if ep > 1:
            prev = out_dir / f"arm3_epoch{ep-1}.pt"
            if prev.exists():
                prev.unlink()

    m_naics_cpu = LinearTfidfClassifier(V, C_n)
    m_naics_cpu.weight.weight.data.copy_(m_naics.weight.weight.detach().cpu().float())
    m_naics_cpu.bias.data.copy_(m_naics.bias.detach().cpu().float())
    m_psc_cpu = LinearTfidfClassifier(V, C_p)
    m_psc_cpu.weight.weight.data.copy_(m_psc.weight.weight.detach().cpu().float())
    m_psc_cpu.bias.data.copy_(m_psc.bias.detach().cpu().float())
    return m_naics_cpu, m_psc_cpu, train_meta


def score_record_cpu(
    desc: str,
    naics_code: str,
    psc_code: str,
    vocab: Dict[str, int],
    idf: np.ndarray,
    naics_to_id: Dict[str, int],
    psc_to_id: Dict[str, int],
    naics_classes: List[str],
    psc_classes: List[str],
    w_naics: np.ndarray,
    b_naics: np.ndarray,
    w_psc: np.ndarray,
    b_psc: np.ndarray,
) -> Dict:
    """Fast single-record CPU inference using pure numpy sparse row gather (realistic production path)."""
    raw = TOKEN_RE.findall((desc or "").lower())
    uni = [t for t in raw if not (len(t) >= 5 and t.isdigit())]
    if len(uni) > 128:
        uni = uni[:128]
    tf: Dict[int, int] = {}
    vget = vocab.get
    for u in uni:
        tid = vget(u)
        if tid is not None:
            tf[tid] = tf.get(tid, 0) + 1
    if len(uni) > 1:
        for i in range(len(uni) - 1):
            tid = vget(f"{uni[i]} {uni[i+1]}")
            if tid is not None:
                tf[tid] = tf.get(tid, 0) + 1

    if not tf:
        return {
            "in_vocab_tokens": 0,
            "naics_known": False,
            "psc_known": False,
            "p_naics": None,
            "rank_naics": None,
            "top1_naics": None,
            "top1_p_naics": None,
            "p_psc": None,
            "rank_psc": None,
            "top1_psc": None,
            "top1_p_psc": None,
        }

    ids = np.fromiter(tf.keys(), dtype=np.int64)
    ws = np.array([(1.0 + math.log(c)) * float(idf[tid]) for tid, c in tf.items()], dtype=np.float32)
    norm = float(np.linalg.norm(ws))
    if norm > 0.0:
        ws /= norm

    # NAICS logits & softmax
    logits_n = ws @ w_naics[ids] + b_naics
    logits_n = logits_n - logits_n.max()
    exp_n = np.exp(logits_n)
    probs_n = exp_n / exp_n.sum()
    top1_n_idx = int(probs_n.argmax())
    top1_p_n = float(probs_n[top1_n_idx])
    nc = (naics_code or "").strip()
    nid = naics_to_id.get(nc)
    if nid is not None:
        p_n = float(probs_n[nid])
        rank_n = int((probs_n > p_n).sum()) + 1
    else:
        p_n = None
        rank_n = None

    # PSC logits & softmax
    logits_p = ws @ w_psc[ids] + b_psc
    logits_p = logits_p - logits_p.max()
    exp_p = np.exp(logits_p)
    probs_p = exp_p / exp_p.sum()
    top1_p_idx = int(probs_p.argmax())
    top1_p_p = float(probs_p[top1_p_idx])
    pc = (psc_code or "").strip().upper()
    pid = psc_to_id.get(pc)
    if pid is not None:
        p_p = float(probs_p[pid])
        rank_p = int((probs_p > p_p).sum()) + 1
    else:
        p_p = None
        rank_p = None

    return {
        "in_vocab_tokens": len(ids),
        "naics_known": nid is not None,
        "psc_known": pid is not None,
        "p_naics": p_n,
        "rank_naics": rank_n,
        "top1_naics": naics_classes[top1_n_idx],
        "top1_p_naics": top1_p_n,
        "p_psc": p_p,
        "rank_psc": rank_p,
        "top1_psc": psc_classes[top1_p_idx],
        "top1_p_psc": top1_p_p,
    }


def load_dev_sets(repo_root: Path) -> List[Tuple[str, Dict]]:
    out = []
    for name, fname in [("t3", "labels.json"), ("fresh", "fresh-labels.json")]:
        d = json.loads((repo_root / "scripts/record-errors-eval" / fname).read_text(encoding="utf-8"))
        for c in d["cases"]:
            if not c.get("excluded") and c.get("status") != "excluded":
                out.append((name, c))
    return out


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--parquet", required=True, type=Path)
    parser.add_argument("--out-dir", required=True, type=Path)
    parser.add_argument("--epochs", type=int, default=2)
    parser.add_argument("--batch-size", type=int, default=8192)
    parser.add_argument("--lr", type=float, default=1e-2)
    args = parser.parse_args()

    repo_root = Path(__file__).resolve().parents[3]
    args.out_dir.mkdir(parents=True, exist_ok=True)
    meta = build_vocab_and_classes(args.parquet, args.out_dir / "vocab_and_classes.pt")
    m_naics, m_psc, train_meta = train_models(
        args.parquet, meta, args.out_dir, epochs=args.epochs, batch_size=args.batch_size, lr=args.lr
    )

    w_naics = m_naics.weight.weight.detach().numpy()
    b_naics = m_naics.bias.detach().numpy()
    w_psc = m_psc.weight.weight.detach().numpy()
    b_psc = m_psc.bias.detach().numpy()

    dev_cases = load_dev_sets(repo_root)
    scored_rows = []

    # Warmup + realistic 1-record-at-a-time CPU latency benchmark (20 passes)
    for _, c in dev_cases[:10]:
        r = c["record"]
        score_record_cpu(
            r.get("description", ""), r.get("naics", ""), r.get("psc", ""),
            meta["vocab"], meta["idf"], meta["naics_to_id"], meta["psc_to_id"],
            meta["naics_classes"], meta["psc_classes"], w_naics, b_naics, w_psc, b_psc,
        )
    t_lat0 = time.perf_counter()
    n_passes = 20
    for _ in range(n_passes):
        for _, c in dev_cases:
            r = c["record"]
            score_record_cpu(
                r.get("description", ""), r.get("naics", ""), r.get("psc", ""),
                meta["vocab"], meta["idf"], meta["naics_to_id"], meta["psc_to_id"],
                meta["naics_classes"], meta["psc_classes"], w_naics, b_naics, w_psc, b_psc,
            )
    cpu_ms = (time.perf_counter() - t_lat0) * 1000.0 / (n_passes * len(dev_cases))

    for sname, c in dev_cases:
        r = c["record"]
        errs = c.get("errors") or []
        has_code = any(e.get("field") in ("codes", "naics", "psc") for e in errs)
        label_kind = "code_error" if has_code else ("clean" if not errs else "non_code_error")
        sc = score_record_cpu(
            r.get("description", ""), r.get("naics", ""), r.get("psc", ""),
            meta["vocab"], meta["idf"], meta["naics_to_id"], meta["psc_to_id"],
            meta["naics_classes"], meta["psc_classes"], w_naics, b_naics, w_psc, b_psc,
        )
        scored_rows.append({"set": sname, "id": c["id"], "label_kind": label_kind, "naics": r.get("naics"), "psc": r.get("psc"), **sc})

    # Grid search on DEV sets ONLY (both OR rule and AND rule, varying prob tau and top-k)
    code_rows = [x for x in scored_rows if x["label_kind"] == "code_error"]
    clean_rows = [x for x in scored_rows if x["label_kind"] == "clean"]

    def eval_rule(mode: str, tau: float, topk: int, min_tok: int = 1, min_top1: float = 0.0) -> Dict:
        def flag_one(x: Dict) -> bool:
            if x["in_vocab_tokens"] < min_tok:
                return False
            f_n = False
            if x["naics_known"] and x["top1_p_naics"] >= min_top1:
                if mode == "or":
                    f_n = (x["p_naics"] < tau) or (x["rank_naics"] > topk)
                elif mode == "and":
                    f_n = (x["p_naics"] < tau) and (x["rank_naics"] > topk)
                elif mode == "prob":
                    f_n = x["p_naics"] < tau
                elif mode == "topk":
                    f_n = x["rank_naics"] > topk
            f_p = False
            if x["psc_known"] and x["top1_p_psc"] >= min_top1:
                if mode == "or":
                    f_p = (x["p_psc"] < tau) or (x["rank_psc"] > topk)
                elif mode == "and":
                    f_p = (x["p_psc"] < tau) and (x["rank_psc"] > topk)
                elif mode == "prob":
                    f_p = x["p_psc"] < tau
                elif mode == "topk":
                    f_p = x["rank_psc"] > topk
            return f_n or f_p

        caught = sum(1 for x in code_rows if flag_one(x))
        fa = sum(1 for x in clean_rows if flag_one(x))
        return {
            "mode": mode,
            "tau": tau,
            "topk": topk,
            "min_tok": min_tok,
            "min_top1": min_top1,
            "caught": caught,
            "code_errors": len(code_rows),
            "recall": round(caught / len(code_rows), 4),
            "false_alarms": fa,
            "clean": len(clean_rows),
            "fpr": round(fa / len(clean_rows), 4),
        }

    grid = []
    for min_tok in [1, 2]:
        for min_top1 in [0.0, 0.25, 0.40]:
            for tau in [1e-4, 5e-4, 1e-3, 2e-3, 5e-3, 1e-2, 2e-2, 5e-2]:
                grid.append(eval_rule("prob", tau, 999999, min_tok, min_top1))
                for topk in [5, 10, 20, 50, 100]:
                    grid.append(eval_rule("or", tau, topk, min_tok, min_top1))
                    grid.append(eval_rule("and", tau, topk, min_tok, min_top1))
            for topk in [5, 10, 20, 50, 100, 200]:
                grid.append(eval_rule("topk", 0.0, topk, min_tok, min_top1))

    # Best dev configs with FPR < 0.05 (<= 3/71 on dev)
    valid = [g for g in grid if g["fpr"] < 0.05]
    valid.sort(key=lambda g: (-g["caught"], g["false_alarms"], -g["min_top1"], g["tau"]))
    out_payload = {
        "train_meta": train_meta,
        "cpu_ms_per_record": round(cpu_ms, 4),
        "dev_scored": len(scored_rows),
        "dev_code_errors": len(code_rows),
        "dev_clean": len(clean_rows),
        "top20_dev_configs_under_5pct_fpr": valid[:20],
        "dev_rows": scored_rows,
    }
    (args.out_dir / "dev_arm3_results.json").write_text(json.dumps(out_payload, indent=2) + "\n", encoding="utf-8")
    print(f"\nArm 3 training complete | total={train_meta['total_seconds']}s | CPU latency={cpu_ms:.4f} ms/record", flush=True)
    print("Top 10 DEV configs (FPR < 5%):", flush=True)
    for g in valid[:10]:
        print(
            f"  mode={g['mode']:4s} tau={g['tau']:<7g} k={g['topk']:<6d} min_tok={g['min_tok']} min_top1={g['min_top1']:.2f} "
            f"-> caught={g['caught']}/{g['code_errors']} ({100*g['recall']:.1f}%) FA={g['false_alarms']}/{g['clean']} ({100*g['fpr']:.1f}%)",
            flush=True,
        )


if __name__ == "__main__":
    main()
