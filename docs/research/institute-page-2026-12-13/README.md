# Mindy Institute studies page: review copy (2026-12-13)

This is a copy of Eric's private dashboard "Mindy Institute studies: getting better GovCon results with AI", put here so it
can be reviewed. It is **not published**: the page itself still says "Drafts for Eric's review, not published", and
only Eric decides whether it is published. Changing this copy does not change the page.

- **Corrected here 2026-12-23:** `data/protest-delay.csv` and the wording around it in `index.html` now count only cases
  whose contract was confirmed (`docs/research/gao-protest-time/contract-audit-v3.csv`). These two files no longer match
  the page as stored on 2026-12-13.
- `index.html`: otherwise the page as stored (last saved 2026-12-13). It is a dashboard page: the numbers shown as "—" in the text
  are filled in by its scripts from the data files below, each marked with `data-source` and `data-field`.
- `data/`: the page's six data files; the other five are byte for byte (SHA-256 checked against the stored copies, CRLF line endings kept).

| File | Feeds | SHA-256 (first 12) |
|---|---|---|
| `data/dod-panel.csv` | Page studies 1-2: can AI name a DoD contract winner; made-up winners | `6ab68d9e5d08` |
| `data/gao-overall.csv` | Page study 3: GAO sustain rate, totals | `c8c9b892105a` |
| `data/gao-by-department.csv` | Page study 3: by department | `ecb4da8d2a4d` |
| `data/gao-by-year.csv` | Page study 3: by year | `13bc2d1a0f20` |
| `data/protest-delay.csv` | Page study 3: did the incumbent keep working after a protest | `6b3cd8bb454e` (corrected 2026-12-23; rates blank where there are too few cases) |
| `data/recompete-facts.csv` | Page study 4: can AI find the facts on a recompete | `039ec3208dff` |

The page numbers its studies 1-4. These are not the ledger's study numbers (`docs/research/RESEARCH-LEDGER.md`).

## What a review should check
1. Every sentence's claim matches its data file (the scripts in `index.html` compute the filled-in numbers).
2. Each data file matches its source study in the repo (the GovCon-Bench runs and the GAO study files) and any later
   correction to it.
3. What the page leaves out or has gone stale on since 2026-12-13. It does not include the forecast-quarter study
   (ledger 4), the 8(a) incumbents study (ledger 9) or the USAspending known-failures study (ledger 10).
4. House rules: unknown is never shown as zero; Mindy appears only as a reference row; no unproven dollar totals.
