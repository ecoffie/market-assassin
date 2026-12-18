# P5 Part A: Granite-Docling v2 vs pdf-parse on DLA SPE60525R0222 (2026-12-14)

Plan and pass marks frozen before any scored run: `docs/research/hf-specialist-models/p5-plan.md` (commit 106b48b4).
CPU only, float32, $0. Runner: `scripts/research/hf-specialist-models/docling_page.py` (model card quick start, one
page image at a time). Schedule scorer: `scripts/research/hf-specialist-models/score_p5_schedule.py`.
Source files: the public SAM.gov attachments of SPE60525R0222 (Amendment 0003, Attachment B schedule, price sheet).

Status: both sizes scored. **500m: MET, narrowly. 2b: NOT MET.**

## Results

| Extractor | Amendment 0003 key fields (of 12) | Schedule item fields (of 74) | Wrong values | CPU s/page (median) |
|---|---|---|---|---|
| pdf-parse (production `extractPdf`) | 0 (text unreadable, readableRatio 0.549) | 74 (100%) | 0 | <1 |
| granite-docling-v2-500m @ 5c755096 | 11 | 74 (100%) | 1 (Amd 0003 effective date) | 79 |
| granite-docling-v2-2b @ 1188de9c | 10 (strict reading, see below) | 73 (98.6%) | 1 invented (delivery ID), 2 misplaced | 265 |

Pass marks for 500m: mark 1 (>= 11/12) **met**; mark 2 (schedule >= pdf-parse) **met** (tie); mark 3 (no invented
values) met on the plan's literal rule, see the effective-date note below. Overall 500m: **MET, narrowly**.

Pass marks for 2b: mark 2 **not met** (73 < 74) and mark 3 **not met**: on page 203, item 0445, it wrote the delivery
ID as `CDGVAPHPSA` (letters swapped; the page prints `CDGVAPHSPA`), a value on no page. Mark 1: 10/12 on the strict
reading. Its reading order put "CODE SPE605" under block 3 (effective date) instead of block 6 (issued by), so field 4
(issuer code) and field 12 (blank effective date) are both scored wrong; on a lenient reading that counts block 4 right
it is 11/12. Either way 2b fails on marks 2 and 3. It also copied "1" into the blank "returning ___ copies" in block
11(a). That value is printed elsewhere on the page (block E), so it is misplaced, not one of the 12 fields. 2b is about
3.4x slower than 500m on CPU (median 265 s a page).

## What the numbers say
- The win is Amendment 0003 only. pdf-parse cannot read that page at all (font-subset text); 500m reads 11 of 12 key
  fields, including the new closing date (January 29, 2026, 12:00 pm EST), the 12:00 AM vs 12:00 pm conflict
  between block 14 and the continuation sheet (both read as written), and the new OET link.
- The miss is block 3 (effective date, blank on the form): 500m filled it with "SPE605", the issuing office code
  printed in block 6. The value exists on the page, so it is misplaced rather than invented, but a reader of the
  output would take it as the effective date. Field 12 is scored wrong.
- The schedule premise did not hold on this document: pdf-parse already reads every sampled CLIN field correctly
  (item, quantity, NSN, delivery ID, base price), so Docling can only tie there, at ~80 CPU seconds a page against
  under one (274 pages = about 6 CPU hours per copy of the schedule with 500m).
- Truth notes (page wins over price sheet): item 0582 page 204 prints Base-Price 2.393700, the price sheet 2.3297;
  items 0503 (page 116) and 0007 (page 239) run onto the next page, so only fields printed on the page are scored
  (80 planned fields -> 74). NSNs for gasoline items carry FSC 9130, not 9140.

## Disclosure
Before the plan was frozen, one speed test of 500m on Amendment 0003 page 1 was run and its output seen; it showed the
same "SPE605" effective-date error. The plan's example of an invented value ("a filled-in effective date") was written
after that test. The 12 fields were read from the page images, not from model output.

## Failures on the way
- 2b crashed on its first page: the 2b checkpoint ships no density router (`density_router_hidden_size: null`), so
  the runner now records `fine_route: null` there and runs the standard route. Restarted; no output was scored from
  the crashed run.
- One 500m page (89) took 762 s because the CPU was shared with the P4 smoke test.

## Files
- `out-500m/`, `out-2b/`: Markdown per page + `log.json` (seconds, route, tokens, token-cap hit, deserialize errors: none).
- `schedule-scores.json`: per item, per field right/missing/wrong for pdf-parse, 500m and 2b.
