# P5b Plan: Granite-Docling v2 500M on 20 Failing Public SAM.gov Solicitation PDFs (Frozen 2026-12-15, Before Scored Run)

## Objective
On public SAM.gov solicitation PDFs that Mindy's current text extraction cannot read (`pdf-parse` + `classifyExtraction` in `src/lib/sam/extraction-quality.ts`), test whether `ibm-granite/granite-docling-v2-500m` (Apache-2.0, IBM base; Part A winner) recovers the key facts accurately, without inventing identifiers, at a usable speed on the Mac Studio (Apple M4 Max, `$0`).

## Model, Provenance & Runtime
- **Model:** `ibm-granite/granite-docling-v2-500m`
- **Pinned HF SHA:** `5c755096c2bda47ca448794fb842f758dd959a58` (exact same checkpoint as Part A)
- **License:** `Apache-2.0` (commercial-safe)
- **Base weights:** Language model `ibm-granite/granite-4.0-350m` (IBM Research, US); vision encoder 157M (shape matches SigLIP2-base, Google, US). Clean-room non-Chinese provenance verified.
- **Hardware & Runtime:** Apple M4 Max (16-core CPU, 40-core GPU, 48 GB unified RAM), PyTorch `2.15.0` MPS `bfloat16` (model card native dtype), `transformers 5.27.1`, `docling-core`, `pypdfium2` 144-DPI rendering, greedy decoding (`do_sample=False`), density router enabled, `max_new_tokens=8192`, offline (`HF_HUB_OFFLINE=1`), `caffeinate -dims`, atomic per-page checkpointing, `$0`.
- **Baseline:** Mindy's production extractor `extractPdf()` (`src/lib/sam/pdf-extract.ts`, `pdf-parse` 2.x) + `classifyExtraction()` (`src/lib/sam/extraction-quality.ts`).

## Frozen Fixture (`docs/benchmarks/fixtures/hf-p5b-sam-failing-pdfs.json`)
- **Source:** Public SAM.gov opportunities search API (`https://sam.gov/api/prod/sgs/v1/search/`, notice types `o` = Solicitation and `k` = Combined Synopsis/Solicitation) + public attachment resources/download endpoints (keyless).
- **Database policy:** Zero production database reads (not even `sam_api_cache`).
- **SAM API usage:** `98` SAM JSON API calls (`8` search + `85` resources + `5` prior probes; `< 300` cap, `0` shared API key quota used) + `242` static PDF downloads, every response cached on disk under `$HOME/.cache/mindy-hf-p5b/`.
- **Date window:** `2026-11-15` to `2026-12-14`, newest first (`20` failing PDFs found inside the primary 30-day window, posted `2026-11-20` to `2026-12-14`; no window extension required).
- **Failure rule:** A PDF fails if `classifyExtraction(text) === "unreadable_encoding"` OR `pdf-parse` returns `< 100` text characters per page on average (sum of trimmed per-page text lengths / `pageCount`). `container_stub` is skipped (not a reading failure). Exact `sha256` duplicates are skipped.
- **Selection:** First `20` failing PDFs in newest-first order, at most `2` per notice, scoring up to the first `5` failing pages of each (`73` scored failing pages total; no PDFs committed to the public repo — URLs + `sha256` only).
- **Failure mix in frozen fixture:**
  - `unreadable_encoding` (garbled font): `4` documents (`19` scored pages; `4/4` docs and `18/19` pages routed by `classifyExtraction`).
  - `scanned_low_text` (`0` extracted chars/page): `16` documents (`54` scored pages; `0/16` docs and `0/54` pages routed by `classifyExtraction`).

## Frozen Truth (`docs/benchmarks/runs/2026-12-15/hf-p5b-docling/truth.json`)
- Hand-transcribed directly from the rendered 144-DPI PNG page images **before** any model run.
- Up to `5` key fields per document (`79` non-null fields across `20` documents, `<= 100` max):
  1. `solicitation_or_notice_number`
  2. `document_title_or_subject`
  3. `date_primary` (issue, response, or effective date)
  4. `issuing_office_or_dodaac`
  5. `table_identifier_or_secondary` (CLIN, NSN/NIIN, part number, occupation/rate code, or quantity/second date)
- Fields genuinely absent or redacted on all scored failing pages of a document (for example, `doc-11` pure aerial satellite map or redacted header blocks) are marked `expected: null` with `omitted_reason` and excluded from the accuracy denominator (never backfilled from SAM notice metadata). Claude will spot-check 5 random documents against the rendered page images.

## Frozen Pass Marks (All 3 Required to MEET P5b)
- **PM1 (Accuracy):** `>= 90%` (`>= 72/79`) of truth fields right in the `granite-docling-v2-500m` Markdown output (exact substring match on the cited failing page after whitespace collapse and case-folding; pure numeric codes require non-alphanumeric token boundaries so short CLINs/codes cannot collide with longer IDs).
- **PM2 (No Invention):** `0` identifiers (notice/solicitation/contract numbers, CLINs, NSNs/NIINs, DoDAACs, wage determination numbers, dates) in the `granite-docling-v2-500m` output across all `73` scored pages that are not printed on the corresponding page image. Audited programmatically via regex extraction of every candidate identifier from all `73` Markdown outputs + direct visual verification against the rendered 144-DPI page PNGs for every discrepancy or non-truth identifier.
- **PM3 (Speed & Cost):** Median `<= 90 s/page` on the Mac Studio (Apple M4 Max; Part A was `~79 s/page` on 4-core CPU). Cost `$0`.

## Reported (Non-Gating)
- `pdf-parse` baseline truth fields right (expected near `0`).
- Per-document and per-page results (`pages.json`, `documents.json`, `out-500m/*.md`).
- Breakdown by failure type (`unreadable_encoding` garbled font vs `scanned_low_text` scanned images).
- Routing gap analysis: whether `classifyExtraction` in `src/lib/sam/extraction-quality.ts` would have routed each document/page to Docling today.

## Smoke Run Disclosure (Format Only, Before Freezing)
After writing and freezing `truth.json`, a 2-document format smoke test was run on `doc-03` page 1 (`unreadable_encoding`, `6.42 s`, `5,032` chars, `0` errors) and `doc-17` page 1 (`scanned_low_text`, `3.52 s`, `2,589` chars, `0` errors) into `/tmp/p5b-smoke-mps/` (deleted afterward; not scored, no truth fields changed). The smoke test uncovered that `transformers>=5.23.0` + `torchvision` are required for the `granite_docling` architecture (upgraded venv to `transformers 5.27.1`, `torchvision 0.29.2`) and verified clean MPS `bfloat16` execution and Markdown formatting before freezing this plan.

## Runners & Scorer
- Collector: `scripts/research/hf-specialist-models/collect_p5b_fixture.mts`
- Inference runner: `scripts/research/hf-specialist-models/run_p5b_docling.py`
- Deterministic scorer & PM2 audit helper: `scripts/research/hf-specialist-models/score_p5b_docling.mts`
