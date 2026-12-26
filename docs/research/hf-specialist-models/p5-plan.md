# P5 plan: Granite-Docling v2 vs pdf-parse on SAM PDFs (frozen 2026-12-14, before any scored run)

Free, local CPU (cloud container, 4 cores, float32). Runner: `scripts/research/hf-specialist-models/docling_page.py`
(model card's Transformers quick start: density router, greedy decoding, DocLang -> Markdown with docling-core).
Baseline: Mindy's production extractor `src/lib/sam/pdf-extract.ts` `extractPdf` (pdf-parse) + `classifyExtraction`.

## Models and licenses
- `ibm-granite/granite-docling-v2-500m` @ `5c755096c2bda47ca448794fb842f758dd959a58`, Apache-2.0. Language model
  `ibm-granite/granite-4.0-350m` (IBM, US); 157M vision encoder, origin not named on the card (shape matches SigLIP2-base, Google).
- `ibm-granite/granite-docling-v2-2b` @ `1188de9c73d1944d15bbd03ea8691fffe9d1ac09`, Apache-2.0. Language model
  `ibm-granite/granite-4.0-1b` (IBM, US); vision encoder SigLIP2 (Google), per the card. No Chinese base in either.

## Part A: DLA SPE60525R0222 (notice d441cf3c3ee048548057c9fd52499db9), files from SAM.gov 2026-12-14
Pages rendered with `pdftoppm -r 144`.

**Amendment 0003** (`Updated Amendment 0003.pdf`, 2 pages). pdf-parse today: 3,884 chars, `unreadable_encoding`
(readableRatio 0.549). Scored on 12 key fields, read by hand from the page images (the source of truth):
1 amendment no. 0003 · 2 solicitation no. SPE60525R0222 · 3 solicitation dated 2025 DEC 09 · 4 issued by DLA Energy
Post, Camps, and Stations, 8725 John J. Kingman Road, Fort Belvoir VA 22060, code SPE605 · 5 block 14 "Opening/Closing
Date Changed to: 2025 DEC 09 / 2026 JAN 29" · 6 block 14 "TIME 12:00 AM" · 7 contractor IS required to sign and
return 1 copy · 8 block 11: "amended as set forth in Item 14" checked, neither "is extended" nor "is not extended"
checked · 9 continuation A: updates Attachment G - PC&S OET User Guide and extends the solicitation · 10 continuation B:
new OET link https://oet.energy.dla.mil/epst_oet/oet.html · 11 continuation C: closing January 29, 2026, no later than
12:00 pm Eastern Standard Time · 12 block 3 effective date is blank (nothing may be put there).
A field is right only if its value is present and attached to the right label. (The source itself conflicts: block 14
says 12:00 AM, the continuation 12:00 pm. Both are scored as written.)

**Attachment B - Schedule** (274 pages; pdf-parse today: 573,558 chars, `ok`). 10 pages drawn with
`random.Random('p5-schedule-v1').sample(range(1, 275), 10)` = 28, 29, 32, 89, 116, 132, 199, 203, 204, 239.
For every line item on those pages: Item no., quantity, NSN, delivery identification, base price. Expected values
come from `Attachment A - Line Item Price Offer Sheet.xlsx` and are confirmed against the page image by hand. Where
they disagree, the page wins and the disagreement is reported. Score = share of item fields right, per extractor
(pdf-parse per-page text split on its `-- N of 274 --` markers vs each model's page Markdown).

## Part B: 20 failing SAM RFPs
Not run yet: no list of failing RFPs exists in the repo, and choosing them needs either a production DB read of the
stored extraction-quality flags or a sweep of public SAM notices. Both need Eric's OK. Plan and pass mark to be added
here before that run.

## Pass marks for Part A (per model size)
1. Amendment 0003: >= 11 of 12 key fields right (pdf-parse gets 0: it returns unreadable text).
2. Schedule: item-field accuracy >= pdf-parse's on the same 10 pages (no regression where pdf-parse already works).
3. No invented values: any value in the output that is on no page (e.g. a filled-in effective date) is a failure of mark 1 or 2.
Speed and $ are reported (CPU seconds per page); they are not pass marks for rung 1.
