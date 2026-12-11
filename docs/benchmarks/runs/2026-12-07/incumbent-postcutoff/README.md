# T4 post-cutoff run outputs (2026-12-07)

- `labels-postcutoff.json`: hand labels for 256 parents (rules in `meta`). Source: `scripts/incumbent-eval/labels-postcutoff.json`.
- `parents.json`: the two merged builds; `followon-dates.json`: `date_signed` of each follow-on read from USAspending.
- `runs/facts/*.json`, `compare-facts.{json,md}`: facts variant (22 scored cases).
- `find/`: web arm as scored. `find-run1/`: Gemini 4 Neon + web first run, where 14 of 22 calls failed with OpenRouter HTTP 402 (in-flight budget); `find/gemini-4-neon_web.json` is the rerun at concurrency 1. Sonnet + web kept its 3 failed calls (counted wrong).
- Candidate lists (about 5 MB) are not archived; rebuild with `build-cases.mts` (commands in the ledger section).
