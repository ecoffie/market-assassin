# Amendment 1: the facts judge moves from Gemini 4 Neon to Gemini 4 Hydrogen

**Date:** 2026-12-13. **Status:** pre-collection: no in-app turn had been run when this was made, so no result could influence it.

## What changes
- The judge for the **facts** criterion (`grade-pooled.mts --judge`) changes from `google/gemini-4-neon` to `google/gemini-4-hydrogen`, in `pass-rule.json` and in `PLAN.md` §7.
- Thresholds, questions, arms, runs and every other criterion are unchanged.
- **Same judge for both arms:** each grader runs once over both arms (`<out>/H` and `<out>/O` in one invocation), so H and O are always graded by the same judge.
- **Recommendations criterion:** `thoroughness.mts` sets its own judge (on main at this date it is hard-coded to Neon; a pending change defaults it to Hydrogen). The report reads the judge from `thoroughness.json`'s `judge` field and records it, never assumes it.

## Why
Neon as judge was about 60% of a week's OpenRouter spend. Eric's coordination session re-graded the 2026-12-11 held-out set (152 answers, 7 setups) with Hydrogen on 2026-12-13:

| | Neon | Hydrogen |
|---|---|---|
| Judge cost for the re-grade | $18.77 | $9.58 |
| Rank of the 7 setups by decision-critical facts | — | Spearman 1.0 vs Neon |
| Same top setup per cell | — | 16 of 24 cells |
| Facts counted | baseline | about 10% fewer |
| Unsupported claims counted | baseline | about 26% fewer |

These figures come from that session's run (measured there, not re-run here).

## Consequence
- Hydrogen ranks setups the same way as Neon, so it is fit for the H-vs-O comparison.
- Its absolute counts differ, so **Hydrogen-graded numbers are never compared with or mixed into Neon-graded numbers**, including the OpenRouter pilot's 335 vs 255 facts.

## Frozen-file checksum
The runner's `manifest.json` records the sha256 of `pass-rule.json`. This amendment changes it:
- before: `2077877f6989be9cb4edb566f30d3529535fdb4182cbf417c49e1fe999f04b08`
- after: `10ffe8b6d93503fbf308c983216a24e70a212d5f5dda0752f8e5561ebc6048ae`

A run directory whose manifest carries the old checksum predates this amendment. None exists.
