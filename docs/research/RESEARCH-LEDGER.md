# Mindy Institute research ledger

Every case study we have started, where it stands, and what is left. **Come back here before starting new research.**
A study is published only after its finding is proven in Mindy (live behaviour or Mindy's own data) and Eric approves.
Rules: every number links to its source; unknown is never zero; no claim about a competitor without a source.

Status: **idea** → **measuring** → **drafted** → **proving in Mindy** → **ready for Eric** → **published**.

| # | Study | Status | Finding so far | What's left | Where |
|---|---|---|---|---|---|
| 1 | When does a recompete really start? | proving in Mindy | 82 recompetes: the end date is a good clock 90 days out (83% within 90 days); a year out, the follow-on starts a median 154 days later | #3148 Step 1 did NOT reproduce on Mindy's own links (467 kept: follow-on starts a median ~96 days BEFORE the as-of end, vs +1 to +156 in T6). Cause confirmed by Codex's read-only diagnosis: 447 of 466 stored follow-ons started before the predecessor's final end, 258 are task orders under an IDV; the legacy finder never required the follow-on to start after the predecessor. Mindy's links measure overlap, not replacement. Next: tighten the finder (start after predecessor end minus a transition window, same office/work), grade it on the T4 hand labels, re-run Step 1 on its links. Paper keeps the 82 hand-confirmed cases meanwhile. Step 2 on hold | `docs/research/recompete-timing/paper-draft.md`, issue #3148, ledger T6 |
| 1b | Will an extended contract be extended again? (chapter 2 of #1) | null result | No steady rise in the chance of another extension as extensions pile up (Mindy cohort, #3148 pull, commit e4a0ff4fe). Same link-quality caveat as #1 | re-check on verified successors with #1; otherwise record as a null result | issue #3150 candidate 4, #3148 |
| 2 | DoD's blind spot: announcements vs USAspending | drafted | 946 of 1,015 DoD awards announced since 2026-09-01 are not yet in the public record; once data lands, 87-95% match within 30 days, same-day dated. Live USAspending confirms DoD obligations stop after August while VA's continue | charts; announced-dollar de-duplication; FY2015 gap; re-run ~March 2027; Mindy intake daily-arrival check (Eric's go); Eric sign-off | `docs/research/dod-announcements/findings.md`, `score.json`, PR #3161 |
| 3 | Who really won the recompete? | measuring | AG-2 hand-checked 80 stored links: about 84% of all 1,650 are wrong, and the wrong-state rule does not catch them (#3147 is now measurement only; cleanup #3153, NAICS "[object Object]" bug #3154). Mindy's stored follow-ons are mostly overlapping awards, not replacements (447/466 start before the predecessor's end, #3148). 43 of 109 hand-confirmed recompetes (39%) went to a task order, a split, or an affiliate/JV under another UEI; Mindy's live links are 470 kept / 1 lost | #3147 cleanup lands; re-grade the live matcher with the any-winner finder; read-only checks in #3150 | issue #3150 candidate 1, ledger T4 |
| 4 | Is the agency forecast a better recompete clock than the end date? | idea | hypothesis | read-only forecast vs award match (#3150) | issue #3150 candidate 2 |
| 5 | Does a GAO protest buy the losing incumbent time? | measuring | GAO denied 85 of 100 incumbent protests; most common issue: the incumbent's own proposal (37) | extension signed during/after the protest (BigQuery, #3150) | issue #3150 candidate 3, ledger T5 |
| 6 | Which AI models know federal contracting? | measuring | general models make up contract facts; Mindy's data cuts that (ledger T1–T4) | write-up; T4 post-cutoff rerun March 2027 | `docs/benchmarks/GOVCON-BENCH-LEDGER.md`, dashboard |
| 7 | How often are public award records wrong? | parked | ~151 estimated errors in 1,500 FY2026 records; Mindy's checks don't clearly win yet (16/34 vs Haiku 27/34) | revisit after the record-check fixes | ledger T3 held-out |

## Log
- 2026-12-10: DoD study scored on the warehouse match (#3161): 946 of 1,015 announced awards since Sep 1 not yet public; cliff confirmed on live USAspending. #3164 merged 12-09 (`d90855bb`), production-verified 12-10.
- 2026-12-09: #3152 (same-vendor hand-offs replace the 90-day cutoff) merged 2026-12-08 (`7f5d798a`). Its fix for incomplete candidate searches (issue #3160) is draft PR #3164. Unseen 47-case test set for scoring both: `scripts/incumbent-eval/labels-holdout.json`. Study 1 Step 1 re-runs on links rebuilt by the merged matcher, after #3164.
- 2026-12-07: 84% of stored follow-on links wrong (AG-2, 80 hand-checked); cleanup moved to #3153. Tighter matcher #3152 back with Codex (drops real matches). war.gov archive complete. #3150 checks done.
- 2026-12-07: #3148 Step 1 (commit e4a0ff4fe): Mindy cohort contradicts T6; treated as a link-quality question, not a refutation, until links are checked.
- 2026-12-07: ledger created. Studies 1–7 from GovCon-Bench and Max's candidates (#3150).
