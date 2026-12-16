"""P3 Arm 4: answerdotai/ModernBERT-base fine-tuned to predict NAICS and PSC from description.

Protocol (Section C.4):
- Clean-room non-Chinese model: answerdotai/ModernBERT-base (Apache-2.0, Answer.AI + LightOn,
  US/France, pinned HF SHA 8949b909ec900327062f0ebf497f51aef5e6f0c8).
- Builds a deterministic ~300k-row code-stratified training slice from FY2018-FY2024
  (caps each code's share while keeping long-tail codes; caps exact (norm_desc, naics, psc) dupes)
  and FY2025 validation splits (stratified ~30k + natural random ~15k). FY2026 strictly excluded.
- Shared ModernBERT-base encoder with masked mean pooling + dual heads (NAICS, PSC), so ONE CPU
  forward pass predicts both codes (targets PM4 <= 50 ms/record on CPU).
- Logs FY2025 validation loss & Top-1/Top-5 curve at every 0.5 epoch (to test scale-up criterion).
- Checkpoints atomically after every epoch outside the repo.
- Evaluates DEV sets ONLY (`labels.json` + `fresh-labels.json`); blind sets are never read here.
"""

import argparse
import hashlib
import json
import math
import os
import re
import time
from collections import Counter
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
import torch
import torch.nn as nn
import torch.nn.functional as F
from transformers import AutoModel, AutoTokenizer

MODEL_ID = "answerdotai/ModernBERT-base"
MODEL_SHA = "8949b909ec900327062f0ebf497f51aef5e6f0c8"
MODEL_LICENSE = "Apache-2.0"
MODEL_BASE = "answerdotai/ModernBERT-base (from scratch, Answer.AI + LightOn, US/France)"

DLA_PREFIX_RE = re.compile(r"^\d{7,14}!")
WS_RE = re.compile(r"\s+")


def norm_desc_for_dedupe(d: str) -> str:
    s = DLA_PREFIX_RE.sub("", (d or "").strip())
    return WS_RE.sub(" ", s).upper()[:120]


def build_stratified_slice(
    parquet_path: Path,
    vocab_meta_path: Path,
    slice_dir: Path,
    psc_cap_train: int = 220,
    naics_cap_train: int = 450,
    psc_hard_cap: int = 350,
    naics_hard_cap: int = 750,
    max_exact_dupes: int = 2,
    psc_cap_val: int = 22,
    naics_cap_val: int = 45,
    val_random_n: int = 15_000,
    seed: int = 20261215,
    reuse_val_dir: Optional[Path] = None,
) -> Dict:
    meta_file = slice_dir / "slice_meta.json"
    if meta_file.exists() and (slice_dir / "train.parquet").exists() and (
        (slice_dir / "val_strat.parquet").exists() or (reuse_val_dir is not None and (reuse_val_dir / "val_strat.parquet").exists())
    ):
        print(f"Using cached stratified slice in {slice_dir}", flush=True)
        return json.loads(meta_file.read_text(encoding="utf-8"))

    t0 = time.time()
    slice_dir.mkdir(parents=True, exist_ok=True)
    vmeta = torch.load(vocab_meta_path, map_location="cpu", weights_only=False)
    naics_to_id: Dict[str, int] = vmeta["naics_to_id"]
    psc_to_id: Dict[str, int] = vmeta["psc_to_id"]

    pf = pq.ParquetFile(parquet_path)
    rng = np.random.default_rng(seed)
    rg_order = rng.permutation(pf.num_row_groups).tolist()

    # Train (FY2018-2024)
    tr_desc, tr_naics, tr_psc, tr_fy = [], [], [], []
    tr_psc_c: Counter = Counter()
    tr_naics_c: Counter = Counter()
    tr_dupe_c: Counter = Counter()

    # Val stratified (FY2025)
    vs_desc, vs_naics, vs_psc = [], [], []
    vs_psc_c: Counter = Counter()
    vs_naics_c: Counter = Counter()
    vs_dupe_c: Counter = Counter()

    # Val natural random reservoir (FY2025)
    vr_desc: List[str] = []
    vr_naics: List[str] = []
    vr_psc: List[str] = []
    fy25_seen = 0

    print(f"Building code-stratified FY18-24 train & FY25 val slices from {pf.metadata.num_rows:,} rows...", flush=True)
    scanned = 0
    for rg_idx, rg in enumerate(rg_order, 1):
        tbl = pf.read_row_group(rg, columns=["fiscal_year", "description", "naics_code", "psc_code"])
        fys = tbl.column("fiscal_year").to_pylist()
        descs = tbl.column("description").to_pylist()
        naicss = tbl.column("naics_code").to_pylist()
        pscs = tbl.column("psc_code").to_pylist()
        n = len(fys)
        perm = rng.permutation(n)
        scanned += n

        for i in perm:
            fy = fys[i]
            d = descs[i]
            nc = naicss[i] or ""
            pc = pscs[i] or ""
            if not d:
                continue
            nid = naics_to_id.get(nc, -1)
            pid = psc_to_id.get(pc, -1)
            if nid < 0 and pid < 0:
                continue

            if fy <= 2024:
                need_p = pid >= 0 and tr_psc_c[pc] < psc_cap_train
                need_n = nid >= 0 and tr_naics_c[nc] < naics_cap_train
                if not (need_p or need_n):
                    continue
                if pid >= 0 and tr_psc_c[pc] >= psc_hard_cap:
                    continue
                if nid >= 0 and tr_naics_c[nc] >= naics_hard_cap:
                    continue
                dk = (norm_desc_for_dedupe(d), nc, pc)
                if tr_dupe_c[dk] >= max_exact_dupes:
                    continue
                tr_dupe_c[dk] += 1
                if pid >= 0:
                    tr_psc_c[pc] += 1
                if nid >= 0:
                    tr_naics_c[nc] += 1
                tr_desc.append(d)
                tr_naics.append(nc)
                tr_psc.append(pc)
                tr_fy.append(fy)
            elif fy == 2025:
                fy25_seen += 1
                # Natural random reservoir
                if len(vr_desc) < val_random_n:
                    vr_desc.append(d)
                    vr_naics.append(nc)
                    vr_psc.append(pc)
                else:
                    j = int(rng.integers(0, fy25_seen))
                    if j < val_random_n:
                        vr_desc[j] = d
                        vr_naics[j] = nc
                        vr_psc[j] = pc

                # Stratified FY2025 val
                need_p = pid >= 0 and vs_psc_c[pc] < psc_cap_val
                need_n = nid >= 0 and vs_naics_c[nc] < naics_cap_val
                if not (need_p or need_n):
                    continue
                if pid >= 0 and vs_psc_c[pc] >= psc_cap_val * 2:
                    continue
                if nid >= 0 and vs_naics_c[nc] >= naics_cap_val * 2:
                    continue
                dk = (norm_desc_for_dedupe(d), nc, pc)
                if vs_dupe_c[dk] >= 1:
                    continue
                vs_dupe_c[dk] += 1
                if pid >= 0:
                    vs_psc_c[pc] += 1
                if nid >= 0:
                    vs_naics_c[nc] += 1
                vs_desc.append(d)
                vs_naics.append(nc)
                vs_psc.append(pc)

        if rg_idx % 2000 == 0 or rg_idx == len(rg_order):
            print(
                f"  scanned {scanned:,} rows ({time.time()-t0:.1f}s) | "
                f"train={len(tr_desc):,} (N={len(tr_naics_c)}, P={len(tr_psc_c)}) | "
                f"val_strat={len(vs_desc):,}",
                flush=True,
            )

    pq.write_table(
        pa.table({"description": tr_desc, "naics_code": tr_naics, "psc_code": tr_psc, "fiscal_year": tr_fy}),
        slice_dir / "train.parquet",
        compression="zstd",
    )
    if reuse_val_dir is None:
        pq.write_table(
            pa.table({"description": vs_desc, "naics_code": vs_naics, "psc_code": vs_psc}),
            slice_dir / "val_strat.parquet",
            compression="zstd",
        )
        pq.write_table(
            pa.table({"description": vr_desc, "naics_code": vr_naics, "psc_code": vr_psc}),
            slice_dir / "val_random.parquet",
            compression="zstd",
        )
    else:
        for fn in ("val_strat.parquet", "val_random.parquet"):
            dst = slice_dir / fn
            if not dst.exists():
                dst.symlink_to((reuse_val_dir / fn).resolve())

    meta = {
        "train_rows": len(tr_desc),
        "train_unique_naics": len(tr_naics_c),
        "train_unique_psc": len(tr_psc_c),
        "train_max_naics_share": max(tr_naics_c.values()) / max(1, len(tr_desc)),
        "train_max_psc_share": max(tr_psc_c.values()) / max(1, len(tr_desc)),
        "train_fy_counts": dict(sorted(Counter(tr_fy).items())),
        "val_strat_rows": len(vs_desc),
        "val_strat_unique_naics": len(vs_naics_c),
        "val_strat_unique_psc": len(vs_psc_c),
        "val_random_rows": len(vr_desc),
        "slice_build_seconds": round(time.time() - t0, 2),
        "caps": {
            "psc_cap_train": psc_cap_train,
            "naics_cap_train": naics_cap_train,
            "psc_hard_cap": psc_hard_cap,
            "naics_hard_cap": naics_hard_cap,
            "max_exact_dupes": max_exact_dupes,
        },
    }
    meta_file.write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    print("Slice built:", json.dumps(meta, indent=2), flush=True)
    return meta


class ModernBertDualClassifier(nn.Module):
    def __init__(self, model_id: str, revision: str, n_naics: int, n_psc: int, dropout: float = 0.1):
        super().__init__()
        self.encoder = AutoModel.from_pretrained(model_id, revision=revision)
        h = self.encoder.config.hidden_size
        self.proj = nn.Sequential(
            nn.Linear(h, h),
            nn.GELU(),
            nn.LayerNorm(h),
            nn.Dropout(dropout),
        )
        self.head_naics = nn.Linear(h, n_naics)
        self.head_psc = nn.Linear(h, n_psc)

    def forward(self, input_ids: torch.Tensor, attention_mask: torch.Tensor) -> Tuple[torch.Tensor, torch.Tensor]:
        out = self.encoder(input_ids=input_ids, attention_mask=attention_mask).last_hidden_state
        mask = attention_mask.unsqueeze(-1).to(out.dtype)
        pooled = (out * mask).sum(dim=1) / mask.sum(dim=1).clamp(min=1e-6)
        feat = self.proj(pooled)
        return self.head_naics(feat), self.head_psc(feat)


def pretokenize_dataset(
    descs: List[str],
    naics_list: List[str],
    psc_list: List[str],
    tokenizer,
    naics_to_id: Dict[str, int],
    psc_to_id: Dict[str, int],
    max_length: int = 96,
) -> Tuple[List[List[int]], np.ndarray, np.ndarray]:
    t0 = time.time()
    all_ids: List[List[int]] = []
    chunk = 16384
    for i in range(0, len(descs), chunk):
        enc = tokenizer(
            descs[i : i + chunk],
            truncation=True,
            max_length=max_length,
            padding=False,
            return_attention_mask=False,
        )
        all_ids.extend(enc["input_ids"])
    yn = np.array([naics_to_id.get(c, -100) for c in naics_list], dtype=np.int64)
    yp = np.array([psc_to_id.get(c, -100) for c in psc_list], dtype=np.int64)
    print(f"Pretokenized {len(descs):,} rows in {time.time()-t0:.1f}s (avg len {sum(len(x) for x in all_ids)/len(all_ids):.1f} tok)", flush=True)
    return all_ids, yn, yp


def make_length_bucketed_batches(
    ids_list: List[List[int]],
    yn: np.ndarray,
    yp: np.ndarray,
    batch_size: int,
    pad_id: int,
    rng: Optional[np.random.Generator] = None,
    megabatch_mult: int = 64,
):
    n = len(ids_list)
    order = rng.permutation(n) if rng is not None else np.arange(n)
    mega = batch_size * megabatch_mult
    batches = []
    for m0 in range(0, n, mega):
        chunk_idx = order[m0 : m0 + mega]
        # Sort within megabatch by token length for minimal padding
        chunk_idx = sorted(chunk_idx.tolist(), key=lambda i: len(ids_list[i]))
        for b0 in range(0, len(chunk_idx), batch_size):
            batches.append(chunk_idx[b0 : b0 + batch_size])
    if rng is not None:
        b_perm = rng.permutation(len(batches))
        batches = [batches[i] for i in b_perm]

    for b_idx in batches:
        max_l = max(len(ids_list[i]) for i in b_idx)
        # Round up to multiple of 8 for clean MPS matmul shapes
        max_l = min(96, ((max_l + 7) // 8) * 8)
        bsz = len(b_idx)
        x = np.full((bsz, max_l), pad_id, dtype=np.int64)
        mask = np.zeros((bsz, max_l), dtype=np.int64)
        for row_i, idx in enumerate(b_idx):
            seq = ids_list[idx][:max_l]
            x[row_i, : len(seq)] = seq
            mask[row_i, : len(seq)] = 1
        yield (
            torch.from_numpy(x),
            torch.from_numpy(mask),
            torch.from_numpy(yn[b_idx]),
            torch.from_numpy(yp[b_idx]),
        )


@torch.no_grad()
def evaluate_val(
    model: ModernBertDualClassifier,
    ids_list: List[List[int]],
    yn: np.ndarray,
    yp: np.ndarray,
    pad_id: int,
    device: torch.device,
    batch_size: int = 256,
) -> Dict:
    model.eval()
    loss_n_sum = loss_p_sum = 0.0
    n_cnt = p_cnt = 0
    n_top1 = n_top5 = p_top1 = p_top5 = 0

    for x, mask, byn, byp in make_length_bucketed_batches(ids_list, yn, yp, batch_size, pad_id, rng=None):
        x = x.to(device)
        mask = mask.to(device)
        byn = byn.to(device)
        byp = byp.to(device)
        with torch.autocast(device_type=device.type, dtype=torch.bfloat16):
            ln, lp = model(x, mask)
        ln = ln.float()
        lp = lp.float()

        mn = byn >= 0
        if mn.any():
            cnt = int(mn.sum().item())
            loss_n_sum += float(F.cross_entropy(ln[mn], byn[mn], reduction="sum").item())
            top5 = ln[mn].topk(5, dim=1).indices
            n_top1 += int((top5[:, 0] == byn[mn]).sum().item())
            n_top5 += int((top5 == byn[mn].unsqueeze(1)).any(dim=1).sum().item())
            n_cnt += cnt
        mp = byp >= 0
        if mp.any():
            cnt = int(mp.sum().item())
            loss_p_sum += float(F.cross_entropy(lp[mp], byp[mp], reduction="sum").item())
            top5 = lp[mp].topk(5, dim=1).indices
            p_top1 += int((top5[:, 0] == byp[mp]).sum().item())
            p_top5 += int((top5 == byp[mp].unsqueeze(1)).any(dim=1).sum().item())
            p_cnt += cnt

    model.train()
    return {
        "loss_naics": round(loss_n_sum / max(1, n_cnt), 4),
        "loss_psc": round(loss_p_sum / max(1, p_cnt), 4),
        "loss_total": round((loss_n_sum / max(1, n_cnt)) + (loss_p_sum / max(1, p_cnt)), 4),
        "naics_top1": round(n_top1 / max(1, n_cnt), 4),
        "naics_top5": round(n_top5 / max(1, n_cnt), 4),
        "psc_top1": round(p_top1 / max(1, p_cnt), 4),
        "psc_top5": round(p_top5 / max(1, p_cnt), 4),
        "n_naics": n_cnt,
        "n_psc": p_cnt,
    }


def load_dev_sets(repo_root: Path) -> List[Tuple[str, Dict]]:
    out = []
    for name, fname in [("t3", "labels.json"), ("fresh", "fresh-labels.json")]:
        d = json.loads((repo_root / "scripts/record-errors-eval" / fname).read_text(encoding="utf-8"))
        for c in d["cases"]:
            if not c.get("excluded") and c.get("status") != "excluded":
                out.append((name, c))
    return out


@torch.no_grad()
def score_record_cpu(
    desc: str,
    naics_code: str,
    psc_code: str,
    tokenizer,
    model_cpu: ModernBertDualClassifier,
    naics_to_id: Dict[str, int],
    psc_to_id: Dict[str, int],
    naics_classes: List[str],
    psc_classes: List[str],
    max_length: int = 96,
) -> Dict:
    enc = tokenizer(desc or "", return_tensors="pt", truncation=True, max_length=max_length)
    ln, lp = model_cpu(enc["input_ids"], enc["attention_mask"])
    pn = F.softmax(ln[0].float(), dim=-1).numpy()
    pp = F.softmax(lp[0].float(), dim=-1).numpy()

    top1_n_idx = int(pn.argmax())
    top1_p_idx = int(pp.argmax())

    nc = (naics_code or "").strip()
    nid = naics_to_id.get(nc)
    if nid is not None:
        p_n = float(pn[nid])
        rank_n = int((pn > p_n).sum()) + 1
    else:
        p_n = None
        rank_n = None

    pc = (psc_code or "").strip().upper()
    pid = psc_to_id.get(pc)
    if pid is not None:
        p_p = float(pp[pid])
        rank_p = int((pp > p_p).sum()) + 1
    else:
        p_p = None
        rank_p = None

    return {
        "token_len": int(enc["input_ids"].shape[1]),
        "naics_known": nid is not None,
        "psc_known": pid is not None,
        "p_naics": p_n,
        "rank_naics": rank_n,
        "top1_naics": naics_classes[top1_n_idx],
        "top1_p_naics": float(pn[top1_n_idx]),
        "p_psc": p_p,
        "rank_psc": rank_p,
        "top1_psc": psc_classes[top1_p_idx],
        "top1_p_psc": float(pp[top1_p_idx]),
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--parquet", required=True, type=Path)
    parser.add_argument("--vocab-meta", required=True, type=Path)
    parser.add_argument("--out-dir", required=True, type=Path)
    parser.add_argument("--epochs", type=int, default=3)
    parser.add_argument("--batch-size", type=int, default=128)
    parser.add_argument("--lr-encoder", type=float, default=5e-5)
    parser.add_argument("--lr-head", type=float, default=5e-4)
    parser.add_argument("--max-length", type=int, default=96)
    parser.add_argument("--psc-cap", type=int, default=220)
    parser.add_argument("--naics-cap", type=int, default=450)
    parser.add_argument("--psc-hard-cap", type=int, default=350)
    parser.add_argument("--naics-hard-cap", type=int, default=750)
    parser.add_argument("--max-exact-dupes", type=int, default=2)
    parser.add_argument("--reuse-val-dir", type=Path, default=None)
    args = parser.parse_args()

    repo_root = Path(__file__).resolve().parents[3]
    args.out_dir.mkdir(parents=True, exist_ok=True)
    slice_dir = args.out_dir / "slice"
    slice_meta = build_stratified_slice(
        args.parquet,
        args.vocab_meta,
        slice_dir,
        psc_cap_train=args.psc_cap,
        naics_cap_train=args.naics_cap,
        psc_hard_cap=args.psc_hard_cap,
        naics_hard_cap=args.naics_hard_cap,
        max_exact_dupes=args.max_exact_dupes,
        reuse_val_dir=args.reuse_val_dir,
    )

    vmeta = torch.load(args.vocab_meta, map_location="cpu", weights_only=False)
    naics_classes = vmeta["naics_classes"]
    psc_classes = vmeta["psc_classes"]
    naics_to_id = vmeta["naics_to_id"]
    psc_to_id = vmeta["psc_to_id"]

    tokenizer = AutoTokenizer.from_pretrained(MODEL_ID, revision=MODEL_SHA)
    pad_id = tokenizer.pad_token_id if tokenizer.pad_token_id is not None else 0

    best_ckpt = args.out_dir / "best_modernbert_base.pt"
    val_curve_path = args.out_dir / "val_curve.json"

    if best_ckpt.exists() and val_curve_path.exists():
        print(f"Loading existing best checkpoint {best_ckpt}", flush=True)
        ck = torch.load(best_ckpt, map_location="cpu", weights_only=False)
        model_cpu = ModernBertDualClassifier(MODEL_ID, MODEL_SHA, len(naics_classes), len(psc_classes))
        model_cpu.load_state_dict(ck["state_dict"])
        train_meta = ck["train_meta"]
        val_curve = json.loads(val_curve_path.read_text(encoding="utf-8"))
    else:
        tr_tbl = pq.read_table(slice_dir / "train.parquet")
        vs_tbl = pq.read_table(slice_dir / "val_strat.parquet")
        vr_tbl = pq.read_table(slice_dir / "val_random.parquet")

        tr_ids, tr_yn, tr_yp = pretokenize_dataset(
            tr_tbl.column("description").to_pylist(),
            tr_tbl.column("naics_code").to_pylist(),
            tr_tbl.column("psc_code").to_pylist(),
            tokenizer, naics_to_id, psc_to_id, args.max_length,
        )
        vs_ids, vs_yn, vs_yp = pretokenize_dataset(
            vs_tbl.column("description").to_pylist(),
            vs_tbl.column("naics_code").to_pylist(),
            vs_tbl.column("psc_code").to_pylist(),
            tokenizer, naics_to_id, psc_to_id, args.max_length,
        )
        vr_ids, vr_yn, vr_yp = pretokenize_dataset(
            vr_tbl.column("description").to_pylist(),
            vr_tbl.column("naics_code").to_pylist(),
            vr_tbl.column("psc_code").to_pylist(),
            tokenizer, naics_to_id, psc_to_id, args.max_length,
        )

        device = torch.device("mps" if torch.backends.mps.is_available() else "cpu")
        model = ModernBertDualClassifier(MODEL_ID, MODEL_SHA, len(naics_classes), len(psc_classes)).to(device)

        enc_params = list(model.encoder.parameters())
        head_params = list(model.proj.parameters()) + list(model.head_naics.parameters()) + list(model.head_psc.parameters())
        optimizer = torch.optim.AdamW(
            [
                {"params": enc_params, "lr": args.lr_encoder, "weight_decay": 0.01},
                {"params": head_params, "lr": args.lr_head, "weight_decay": 0.01},
            ]
        )

        steps_per_epoch = math.ceil(len(tr_ids) / args.batch_size)
        total_steps = steps_per_epoch * args.epochs
        warmup_steps = max(100, int(0.05 * total_steps))

        def lr_lambda(step: int) -> float:
            if step < warmup_steps:
                return float(step + 1) / float(warmup_steps)
            progress = float(step - warmup_steps) / float(max(1, total_steps - warmup_steps))
            return max(0.05, 0.5 * (1.0 + math.cos(math.pi * progress)))

        scheduler = torch.optim.lr_scheduler.LambdaLR(optimizer, lr_lambda)

        val_curve = []
        best_val_loss = float("inf")
        best_epoch_frac = 0.0
        global_step = 0
        t_train0 = time.time()

        print(
            f"Training {MODEL_ID} ({MODEL_SHA[:12]}) on {device} | train={len(tr_ids):,} | "
            f"val_strat={len(vs_ids):,} | val_rand={len(vr_ids):,} | epochs={args.epochs} | steps={total_steps:,}",
            flush=True,
        )

        for ep in range(1, args.epochs + 1):
            t_ep0 = time.time()
            rng = np.random.default_rng(100 + ep)
            model.train()
            ep_step = 0
            half_step = steps_per_epoch // 2
            win_loss = 0.0
            win_n = 0

            for x, mask, byn, byp in make_length_bucketed_batches(tr_ids, tr_yn, tr_yp, args.batch_size, pad_id, rng=rng):
                x = x.to(device)
                mask = mask.to(device)
                byn = byn.to(device)
                byp = byp.to(device)

                optimizer.zero_grad(set_to_none=True)
                with torch.autocast(device_type=device.type, dtype=torch.bfloat16):
                    ln, lp = model(x, mask)
                    loss_n = F.cross_entropy(ln.float(), byn, ignore_index=-100)
                    loss_p = F.cross_entropy(lp.float(), byp, ignore_index=-100)
                    loss = loss_n + loss_p

                loss.backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                optimizer.step()
                scheduler.step()

                global_step += 1
                ep_step += 1
                win_loss += float(loss.item())
                win_n += 1

                if ep_step % 300 == 0:
                    if device.type == "mps":
                        torch.mps.synchronize()
                    el = time.time() - t_ep0
                    rows_done = ep_step * args.batch_size
                    print(
                        f"  ep {ep}/{args.epochs} step {ep_step}/{steps_per_epoch} | "
                        f"{rows_done/el:,.0f} rows/s | train_loss={win_loss/win_n:.4f} | "
                        f"lr_enc={scheduler.get_last_lr()[0]:.2e}",
                        flush=True,
                    )
                    win_loss = 0.0
                    win_n = 0

                if ep_step == half_step:
                    if device.type == "mps":
                        torch.mps.synchronize()
                    m_strat = evaluate_val(model, vs_ids, vs_yn, vs_yp, pad_id, device)
                    entry = {
                        "epoch_frac": round(ep - 0.5, 2),
                        "global_step": global_step,
                        "elapsed_seconds": round(time.time() - t_train0, 1),
                        "val_strat_fy25": m_strat,
                    }
                    val_curve.append(entry)
                    print(
                        f"  [VAL ep {ep-0.5:.1f}] FY25 strat: loss={m_strat['loss_total']:.4f} "
                        f"(N top1={m_strat['naics_top1']:.3f} top5={m_strat['naics_top5']:.3f} | "
                        f"P top1={m_strat['psc_top1']:.3f} top5={m_strat['psc_top5']:.3f})",
                        flush=True,
                    )

            if device.type == "mps":
                torch.mps.synchronize()
            m_strat = evaluate_val(model, vs_ids, vs_yn, vs_yp, pad_id, device)
            m_rand = evaluate_val(model, vr_ids, vr_yn, vr_yp, pad_id, device)
            entry = {
                "epoch_frac": float(ep),
                "global_step": global_step,
                "elapsed_seconds": round(time.time() - t_train0, 1),
                "val_strat_fy25": m_strat,
                "val_random_fy25": m_rand,
            }
            val_curve.append(entry)
            val_curve_path.write_text(json.dumps(val_curve, indent=2) + "\n", encoding="utf-8")
            print(
                f"  [VAL ep {ep:.1f}] FY25 strat: loss={m_strat['loss_total']:.4f} "
                f"(N top1={m_strat['naics_top1']:.3f} top5={m_strat['naics_top5']:.3f} | "
                f"P top1={m_strat['psc_top1']:.3f} top5={m_strat['psc_top5']:.3f}) || "
                f"FY25 rand: loss={m_rand['loss_total']:.4f} "
                f"(N top1={m_rand['naics_top1']:.3f} | P top1={m_rand['psc_top1']:.3f})",
                flush=True,
            )

            if m_strat["loss_total"] < best_val_loss:
                best_val_loss = m_strat["loss_total"]
                best_epoch_frac = float(ep)
                train_meta = {
                    "model_id": MODEL_ID,
                    "hf_sha": MODEL_SHA,
                    "license": MODEL_LICENSE,
                    "base_weights": MODEL_BASE,
                    "epochs_completed": ep,
                    "best_epoch": best_epoch_frac,
                    "best_val_strat_loss": best_val_loss,
                    "train_rows": len(tr_ids),
                    "val_strat_rows": len(vs_ids),
                    "val_random_rows": len(vr_ids),
                    "batch_size": args.batch_size,
                    "lr_encoder": args.lr_encoder,
                    "lr_head": args.lr_head,
                    "max_length": args.max_length,
                    "train_seconds": round(time.time() - t_train0, 2),
                    "slice_meta": slice_meta,
                }
                tmp = best_ckpt.with_suffix(".pt.tmp")
                torch.save(
                    {
                        "state_dict": {k: v.detach().cpu() for k, v in model.state_dict().items()},
                        "train_meta": train_meta,
                    },
                    tmp,
                )
                tmp.replace(best_ckpt)

        # Update train_seconds in saved best checkpoint to total training wall time
        ck = torch.load(best_ckpt, map_location="cpu", weights_only=False)
        ck["train_meta"]["total_train_seconds"] = round(time.time() - t_train0, 2)
        train_meta = ck["train_meta"]
        tmp = best_ckpt.with_suffix(".pt.tmp")
        torch.save(ck, tmp)
        tmp.replace(best_ckpt)

        model_cpu = ModernBertDualClassifier(MODEL_ID, MODEL_SHA, len(naics_classes), len(psc_classes))
        model_cpu.load_state_dict(ck["state_dict"])

    # Evaluate on CPU (realistic 1-record-at-a-time latency for PM4 + DEV sets ONLY)
    model_cpu.eval()
    dev_cases = load_dev_sets(repo_root)

    # Warmup
    for _, c in dev_cases[:5]:
        r = c["record"]
        score_record_cpu(
            r.get("description", ""), r.get("naics", ""), r.get("psc", ""),
            tokenizer, model_cpu, naics_to_id, psc_to_id, naics_classes, psc_classes, args.max_length,
        )

    scored_rows = []
    latencies_ms = []
    for sname, c in dev_cases:
        r = c["record"]
        errs = c.get("errors") or []
        has_code = any(e.get("field") in ("codes", "naics", "psc") for e in errs)
        label_kind = "code_error" if has_code else ("clean" if not errs else "non_code_error")
        t0 = time.perf_counter()
        sc = score_record_cpu(
            r.get("description", ""), r.get("naics", ""), r.get("psc", ""),
            tokenizer, model_cpu, naics_to_id, psc_to_id, naics_classes, psc_classes, args.max_length,
        )
        latencies_ms.append((time.perf_counter() - t0) * 1000.0)
        scored_rows.append({"set": sname, "id": c["id"], "label_kind": label_kind, "naics": r.get("naics"), "psc": r.get("psc"), **sc})

    lat_arr = np.array(latencies_ms)
    code_rows = [x for x in scored_rows if x["label_kind"] == "code_error"]
    clean_rows = [x for x in scored_rows if x["label_kind"] == "clean"]

    # Grid search on DEV sets ONLY
    grid = []
    for min_top1 in [0.0, 0.25, 0.40, 0.50]:
        for tau in [1e-4, 5e-4, 1e-3, 2e-3, 5e-3, 1e-2, 2e-2, 3e-2, 5e-2, 0.08, 0.10]:
            for mode in ["prob", "or", "and"]:
                ks = [999999] if mode == "prob" else [5, 10, 20, 50, 100]
                for topk in ks:
                    def flag_one(x: Dict) -> bool:
                        fn = False
                        if x["naics_known"] and x["top1_p_naics"] >= min_top1:
                            if mode == "prob":
                                fn = x["p_naics"] < tau
                            elif mode == "or":
                                fn = (x["p_naics"] < tau) or (x["rank_naics"] > topk)
                            elif mode == "and":
                                fn = (x["p_naics"] < tau) and (x["rank_naics"] > topk)
                        fp = False
                        if x["psc_known"] and x["top1_p_psc"] >= min_top1:
                            if mode == "prob":
                                fp = x["p_psc"] < tau
                            elif mode == "or":
                                fp = (x["p_psc"] < tau) or (x["rank_psc"] > topk)
                            elif mode == "and":
                                fp = (x["p_psc"] < tau) and (x["rank_psc"] > topk)
                        return fn or fp

                    caught = sum(1 for x in code_rows if flag_one(x))
                    fa = sum(1 for x in clean_rows if flag_one(x))
                    grid.append({
                        "mode": mode,
                        "tau": tau,
                        "topk": topk,
                        "min_top1": min_top1,
                        "caught": caught,
                        "code_errors": len(code_rows),
                        "recall": round(caught / len(code_rows), 4),
                        "false_alarms": fa,
                        "clean": len(clean_rows),
                        "fpr": round(fa / len(clean_rows), 4),
                    })

    valid = [g for g in grid if g["fpr"] < 0.05]
    valid.sort(key=lambda g: (-g["caught"], g["false_alarms"], -g["min_top1"], g["tau"]))

    out_payload = {
        "train_meta": train_meta,
        "val_curve": val_curve,
        "cpu_latency_ms": {
            "mean": round(float(lat_arr.mean()), 2),
            "median": round(float(np.median(lat_arr)), 2),
            "p90": round(float(np.percentile(lat_arr, 90)), 2),
            "max": round(float(lat_arr.max()), 2),
        },
        "dev_scored": len(scored_rows),
        "dev_code_errors": len(code_rows),
        "dev_clean": len(clean_rows),
        "top20_dev_configs_under_5pct_fpr": valid[:20],
        "dev_rows": scored_rows,
    }
    (args.out_dir / "dev_arm4_results.json").write_text(json.dumps(out_payload, indent=2) + "\n", encoding="utf-8")
    print(
        f"\nArm 4 ModernBERT-base complete | train_time={train_meta.get('total_train_seconds', train_meta.get('train_seconds'))}s | "
        f"CPU latency mean={lat_arr.mean():.2f}ms median={np.median(lat_arr):.2f}ms p90={np.percentile(lat_arr, 90):.2f}ms",
        flush=True,
    )
    print("Top 10 DEV configs (FPR < 5%):", flush=True)
    for g in valid[:10]:
        print(
            f"  mode={g['mode']:4s} tau={g['tau']:<7g} k={g['topk']:<6d} min_top1={g['min_top1']:.2f} "
            f"-> caught={g['caught']}/{g['code_errors']} ({100*g['recall']:.1f}%) FA={g['false_alarms']}/{g['clean']} ({100*g['fpr']:.1f}%)",
            flush=True,
        )


if __name__ == "__main__":
    main()
