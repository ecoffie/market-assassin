# Harness v2 held-out result (2026-12-11)

Frozen rule: `../frozen-v2-2026-12-11.json` (G1v2). Questions V1-V8, 3 runs, Haiku 5.5 and GPT-6 Luna, arms natural / depth / harness2; Opus 5.5 one run as reference.

Result: **G1v2 NOT MET.** Every check passed except one: Haiku with harness v2 had 1 invented entity against 0 for plain Haiku ("Fort Worth District" in V6 run 3: real, but not in any tool result). Luna passed every check.

Decision-critical facts over 3 runs: Haiku harness2 335 vs natural 255 vs depth 227 (won 3 of 3 runs); Luna harness2 204 vs natural 69 vs depth 75 (won 3 of 3). Opus one run: 93 (Haiku harness2 averaged 112 per run).

Luna answers that hit OpenRouter's 20 requests/minute new-account limit (25 of 72) were re-run one at a time before grading; no errored answer was graded.

Files: `grades-pooled.json` (pooled fact grading, judge Gemini 4 Neon), `thoroughness.json` (dimensions, recommendations), `g1v2-result.txt` (output of `score-g1v2.py`).
Contact emails and phone numbers in the graded facts are redacted; counts are unchanged.
