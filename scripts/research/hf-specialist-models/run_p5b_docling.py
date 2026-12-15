"""P5b: run ibm-granite/granite-docling-v2-500m on 20 failing SAM.gov PDFs (up to 5 failing pages each).

Reuses the Part A Transformers quick start from docling_page.py (density router, greedy decoding,
DocLang -> Markdown via docling-core) with 144-DPI PDF page rendering via pypdfium2 and atomic
per-page checkpointing.

Usage:
  # Format smoke test (non-scored, outputs to /tmp/p5b-smoke):
  /tmp/hf-specialist-venv/bin/python scripts/research/hf-specialist-models/run_p5b_docling.py \
      --smoke-pages doc-03:1,doc-17:1 --out /tmp/p5b-smoke --device cpu

  # Full scored run (after freezing & pushing fixture + truth + p5b-plan.md):
  caffeinate -dims /tmp/hf-specialist-venv/bin/python scripts/research/hf-specialist-models/run_p5b_docling.py \
      --fixture docs/benchmarks/fixtures/hf-p5b-sam-failing-pdfs.json \
      --truth docs/benchmarks/runs/2026-12-15/hf-p5b-docling/truth.json \
      --out docs/benchmarks/runs/2026-12-15/hf-p5b-docling \
      --device <cpu|mps>
"""

import argparse
import hashlib
import json
import os
import re
import statistics
import time
import urllib.request
from pathlib import Path

import pypdfium2 as pdfium
import torch
from PIL import Image
from docling_core.transforms.deserializer.doclang import DocLangDocDeserializer
from transformers import AutoModelForImageTextToText, AutoProcessor

DEFAULT_MODEL = "ibm-granite/granite-docling-v2-500m"
DEFAULT_REVISION = "5c755096c2bda47ca448794fb842f758dd959a58"
DEFAULT_CACHE_DIR = Path(os.environ.get("P5B_CACHE_DIR", os.path.expanduser("~/.cache/mindy-hf-p5b")))
RENDER_DPI = 144


def atomic_write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def atomic_write_json(path: Path, obj: object) -> None:
    atomic_write_text(path, json.dumps(obj, indent=2, ensure_ascii=False) + "\n")


def ensure_pdf_cached(doc: dict, cache_dir: Path) -> Path:
    pdf_path = cache_dir / "sam-files" / f"{doc['sam_file_id']}.bin"
    if not pdf_path.exists():
        pdf_path.parent.mkdir(parents=True, exist_ok=True)
        req = urllib.request.Request(
            doc["attachment_url"],
            headers={"User-Agent": "Mindy-GovConGiants (hello@getmindy.ai)", "Accept": "*/*"},
        )
        with urllib.request.urlopen(req, timeout=45) as resp:
            data = resp.read()
        tmp = pdf_path.with_suffix(".bin.tmp")
        tmp.write_bytes(data)
        os.replace(tmp, pdf_path)
    actual_sha = hashlib.sha256(pdf_path.read_bytes()).hexdigest()
    if actual_sha != doc["sha256"]:
        raise RuntimeError(
            f"SHA256 mismatch for {doc['doc_id']} ({doc['filename']}): "
            f"expected {doc['sha256']}, got {actual_sha}"
        )
    return pdf_path


def ensure_page_rendered(doc: dict, page_num: int, cache_dir: Path) -> Path:
    pages_dir = cache_dir / "pages"
    pages_dir.mkdir(parents=True, exist_ok=True)
    png_path = pages_dir / f"{doc['doc_id']}_p{page_num:03d}.png"
    if png_path.exists():
        return png_path
    pdf_path = ensure_pdf_cached(doc, cache_dir)
    pdf = pdfium.PdfDocument(str(pdf_path))
    try:
        page = pdf[page_num - 1]
        pil_img = page.render(scale=RENDER_DPI / 72.0).to_pil()
        tmp = png_path.with_suffix(".png.tmp")
        pil_img.save(tmp, format="PNG")
        os.replace(tmp, png_path)
    finally:
        pdf.close()
    return png_path


def normalize_text(s: str) -> str:
    """Whitespace + case normalization for PM1 exact matching."""
    return re.sub(r"\s+", " ", (s or "")).strip().lower()


def field_matches(expected: str, text: str) -> bool:
    norm_exp = normalize_text(expected)
    norm_txt = normalize_text(text)
    if not norm_exp or not norm_txt:
        return False
    # For pure short numeric codes (e.g. '0001', '0002', '232', '01011'), require non-alnum boundaries
    if re.fullmatch(r"[0-9]+", norm_exp):
        pattern = r"(?<![a-z0-9])" + re.escape(norm_exp) + r"(?![a-z0-9])"
        return re.search(pattern, norm_txt) is not None
    return norm_exp in norm_txt


def extract_candidate_identifiers(md_text: str) -> dict:
    """Extract identifier-like tokens from model Markdown for PM2 hallucination audit."""
    text = md_text or ""
    # Solicitation / contract / PO / BPA / PIID / WD / NIIN / NSN / DoDAAC / CAGE / Dates
    patterns = {
        "nsn_niin": re.findall(r"\b(?:\d{4}-)?\d{2}-[A-Z0-9]{3}-\d{4}\b", text),
        "solicitation_or_piid": re.findall(
            r"\b(?:[A-Z]{1,3}\d[A-Z0-9]{2,5}[-]?\d{2}[-]?[A-Z0-9]{1,2}[-]?\d{3,6}|36C\d{3}-\d{2}-[A-Z]{2}-\d{4}|CA\d{8}|UT\d{8}|6323-CB02|1333MH\d{2}[A-Z]\d{4}|N\d{5}-\d{2}-[A-Z]-\d{4})\b",
            text,
        ),
        "wage_det_or_std": re.findall(
            r"\b(?:19\d{2}-\d{4}|20\d{2}-\d{4}|ASTM\s+D[-]?\d{3,4}(?:-\d{2})?|MIL-STD-\d+[A-Z]?|DLAI\s+\d+\.\d+|FAR\s+\d+\.\d+(?:-\d+)?)\b",
            text,
        ),
        "dodaac_or_code": re.findall(r"\b(?:FA\d{4}|N\d{5}|SPE\d{3}|W\d{2}[A-Z0-9]{3}|36C\d{3}|70Z\d{3})\b", text),
        "clin_4digit": re.findall(r"(?:^|\|\s*)(00\d{2})(?:\s*\||\s)", text, flags=re.MULTILINE),
        "dates": re.findall(
            r"\b(?:\d{1,2}/\d{1,2}/\d{2,4}|\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{4}|(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},?\s+\d{4}|(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{4})\b",
            text,
            flags=re.IGNORECASE,
        ),
    }
    return {k: sorted(set(v)) for k, v in patterns.items()}


def load_model_and_processor(model_id: str, revision: str, device: str, dtype_name: str, offline: bool):
    dtype_map = {
        "float32": torch.float32,
        "bfloat16": torch.bfloat16,
        "float16": torch.float16,
    }
    dtype = dtype_map[dtype_name]
    if device == "cpu":
        torch.set_num_threads(max(1, torch.get_num_threads()))
    proc = AutoProcessor.from_pretrained(model_id, revision=revision, local_files_only=offline)
    model = AutoModelForImageTextToText.from_pretrained(
        model_id,
        revision=revision,
        dtype=dtype,
        local_files_only=offline,
    )
    model = model.to(device).eval()
    return proc, model, dtype


def run_one_page(proc, model, device: str, dtype: torch.dtype, img_path: Path, max_new_tokens: int) -> dict:
    img = Image.open(img_path).convert("RGB")
    msgs = [{"role": "user", "content": [{"type": "image", "image": img}, {"type": "text", "text": "<doclang>"}]}]

    def prep(fine: bool):
        inp = proc.apply_chat_template(
            msgs,
            add_generation_prompt=True,
            tokenize=True,
            return_dict=True,
            return_tensors="pt",
            processor_kwargs={"fine_route": fine},
        )
        moved = {}
        for k, v in inp.items():
            if torch.is_tensor(v):
                if v.is_floating_point():
                    moved[k] = v.to(device=device, dtype=dtype)
                else:
                    moved[k] = v.to(device=device)
            else:
                moved[k] = v
        return moved

    t0 = time.time()
    inputs = prep(False)
    fine = None
    if getattr(model.config, "density_router_hidden_size", None):
        with torch.inference_mode():
            fine = bool(model.model.predict_fine_route(inputs["pixel_values"], inputs["pixel_attention_mask"])[0])
    if fine:
        inputs = prep(True)

    gen_kwargs = {"max_new_tokens": max_new_tokens, "do_sample": False}
    if fine:
        gen_kwargs["fine_route"] = True
    with torch.inference_mode():
        o = model.generate(**inputs, **gen_kwargs)
    if device == "mps":
        torch.mps.synchronize()
    elapsed = round(time.time() - t0, 2)

    gen = o[0, inputs["input_ids"].shape[1] :]
    dl = proc.decode(gen, skip_special_tokens=False)
    eos = proc.tokenizer.eos_token
    if eos and dl.endswith(eos):
        dl = dl[: -len(eos)]

    try:
        md = DocLangDocDeserializer().deserialize_str(dl).export_to_markdown()
        err = None
    except Exception as e:  # recorded, never hidden
        md, err = "", repr(e)[:300]

    return {
        "seconds": elapsed,
        "fine_route": fine,
        "new_tokens": int(gen.shape[0]),
        "hit_token_cap": int(gen.shape[0]) >= max_new_tokens,
        "doclang_chars": len(dl),
        "md_chars": len(md),
        "deserialize_error": err,
        "doclang": dl,
        "markdown": md,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--fixture", default="docs/benchmarks/fixtures/hf-p5b-sam-failing-pdfs.json")
    ap.add_argument("--truth", default="docs/benchmarks/runs/2026-12-15/hf-p5b-docling/truth.json")
    ap.add_argument("--out", required=True)
    ap.add_argument("--model", default=DEFAULT_MODEL)
    ap.add_argument("--revision", default=DEFAULT_REVISION)
    ap.add_argument("--device", choices=["cpu", "mps"], default="cpu")
    ap.add_argument("--dtype", choices=["float32", "bfloat16", "float16"], default="float32")
    ap.add_argument("--max-new-tokens", type=int, default=8192)
    ap.add_argument("--cache-dir", default=str(DEFAULT_CACHE_DIR))
    ap.add_argument("--offline", action="store_true", default=True)
    ap.add_argument("--smoke-pages", default=None, help="Comma-separated doc-XX:page list for format smoke test")
    args = ap.parse_args()

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    md_dir = out_dir / "out-500m"
    md_dir.mkdir(parents=True, exist_ok=True)
    cache_dir = Path(args.cache_dir)
    doclang_cache_dir = cache_dir / "doclang-500m"
    doclang_cache_dir.mkdir(parents=True, exist_ok=True)

    fixture = json.loads(Path(args.fixture).read_text(encoding="utf-8"))
    docs_by_id = {d["doc_id"]: d for d in fixture["documents"]}

    if args.smoke_pages:
        work_items = []
        for token in args.smoke_pages.split(","):
            did, pstr = token.strip().split(":")
            work_items.append((docs_by_id[did], int(pstr)))
        checkpoint_path = out_dir / "smoke-checkpoint.json"
    else:
        work_items = []
        for doc in fixture["documents"]:
            for pn in doc["page_numbers"]:
                work_items.append((doc, int(pn)))
        checkpoint_path = cache_dir / "p5b-500m-checkpoint.json"

    # Load checkpoint if resuming
    completed: dict[str, dict] = {}
    if checkpoint_path.exists():
        cp = json.loads(checkpoint_path.read_text(encoding="utf-8"))
        for row in cp.get("pages", []):
            key = f"{row['doc_id']}_p{row['page_num']:03d}"
            completed[key] = row
        print(f"[resume] Loaded {len(completed)}/{len(work_items)} completed pages from {checkpoint_path}", flush=True)

    print(
        f"[init] model={args.model} rev={args.revision} device={args.device} dtype={args.dtype} "
        f"pages_total={len(work_items)} remaining={len(work_items) - len(completed)}",
        flush=True,
    )

    t_load0 = time.time()
    proc, model, dtype = load_model_and_processor(args.model, args.revision, args.device, args.dtype, args.offline)
    load_seconds = round(time.time() - t_load0, 2)
    print(f"[model loaded] {load_seconds}s on {args.device} ({args.dtype})", flush=True)

    run_t0 = time.time()
    page_rows: list[dict] = []

    for idx, (doc, page_num) in enumerate(work_items, 1):
        stem = f"{doc['doc_id']}_p{page_num:03d}"
        md_path = md_dir / f"{stem}.md"
        dl_path = doclang_cache_dir / f"{stem}.doclang"

        if stem in completed and md_path.exists():
            page_rows.append(completed[stem])
            continue

        img_path = ensure_page_rendered(doc, page_num, cache_dir)
        res = run_one_page(proc, model, args.device, dtype, img_path, args.max_new_tokens)

        atomic_write_text(md_path, res["markdown"])
        atomic_write_text(dl_path, res["doclang"])

        page_detail = next(
            (p for p in doc.get("scored_page_details", []) if int(p["page_num"]) == page_num),
            {},
        )
        row = {
            "doc_id": doc["doc_id"],
            "notice_id": doc["notice_id"],
            "filename": doc["filename"],
            "page_num": page_num,
            "stem": stem,
            "doc_failure_reason": doc["failure_reason"],
            "page_failure_reason": page_detail.get("page_failure_reason"),
            "classify_extraction_doc": doc["classify_extraction"],
            "classify_extraction_page": page_detail.get("classify_extraction"),
            "would_classify_extraction_route_page": page_detail.get("classify_extraction") == "unreadable_encoding",
            "pdf_parse_page_chars": page_detail.get("chars"),
            "seconds": res["seconds"],
            "fine_route": res["fine_route"],
            "new_tokens": res["new_tokens"],
            "hit_token_cap": res["hit_token_cap"],
            "doclang_chars": res["doclang_chars"],
            "md_chars": res["md_chars"],
            "deserialize_error": res["deserialize_error"],
            "candidate_identifiers": extract_candidate_identifiers(res["markdown"]),
        }
        completed[stem] = row
        page_rows.append(row)

        # Atomic checkpoint after EVERY page
        ordered_cp = [completed[f"{d['doc_id']}_p{pn:03d}"] for d, pn in work_items if f"{d['doc_id']}_p{pn:03d}" in completed]
        atomic_write_json(
            checkpoint_path,
            {
                "model": args.model,
                "revision": args.revision,
                "device": args.device,
                "dtype": args.dtype,
                "load_seconds": load_seconds,
                "completed_pages": len(ordered_cp),
                "total_pages": len(work_items),
                "pages": ordered_cp,
            },
        )
        print(
            f"[{idx}/{len(work_items)}] {stem} {res['seconds']}s fine={res['fine_route']} "
            f"tok={res['new_tokens']} md={res['md_chars']} err={res['deserialize_error']}",
            flush=True,
        )

    wall_seconds = round(time.time() - run_t0, 2)
    ordered_rows = [completed[f"{d['doc_id']}_p{pn:03d}"] for d, pn in work_items]
    secs = [r["seconds"] for r in ordered_rows]
    med_s = round(statistics.median(secs), 2) if secs else 0.0
    mean_s = round(statistics.mean(secs), 2) if secs else 0.0
    sorted_s = sorted(secs)
    p90_s = round(sorted_s[min(len(sorted_s) - 1, int(0.9 * len(sorted_s)))], 2) if sorted_s else 0.0

    atomic_write_json(
        out_dir / "pages.json",
        {
            "model": args.model,
            "revision": args.revision,
            "device": args.device,
            "dtype": args.dtype,
            "load_seconds": load_seconds,
            "run_wall_seconds": wall_seconds,
            "total_page_inference_seconds": round(sum(secs), 2),
            "median_seconds_per_page": med_s,
            "mean_seconds_per_page": mean_s,
            "p90_seconds_per_page": p90_s,
            "pages": ordered_rows,
        },
    )
    print(
        f"\n[DONE] pages={len(ordered_rows)} median={med_s}s/page mean={mean_s}s/page "
        f"p90={p90_s}s/page sum={round(sum(secs), 2)}s wall={wall_seconds}s",
        flush=True,
    )


if __name__ == "__main__":
    main()
