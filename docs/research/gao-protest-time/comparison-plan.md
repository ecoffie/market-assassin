# Study 5 comparison group: plan v2 (frozen before any control is pulled)

Status: **draft v2, for independent review (Antigravity) before anything runs.** $0: public USAspending data only.
v1 (2026-12-17) was not reviewed or run; v2 replaces it after the research-study skill's plan checks (§4) found
choices the v1 text left to the coder (listed under "What changed from v1").

## Question, and why it is worth running
16 of 33 protested incumbent contracts kept working past their end date other than through a routine option year
(`end_dates.csv`, `findings.md`). Is that more than for contracts nobody protested? Without a comparison, 48% is a
description, not an effect of the protest.

Worth it either way: the control side alone answers a question incumbents and challengers ask, "how often does a
contract near its end get extended, short-optioned or bridged anyway?", which no study here measures yet. Cost: about
10 to 25 hours of background downloads (per-award histories arrive at 20 to 30 an hour), no model calls.

## Order of work (no rule is chosen after a control is seen)
1. This plan passes independent review.
2. `comparison.py pull` and `measure` and the protester-name parser are written to these rules, tested offline,
   committed and pushed; the commit is recorded in `findings.md`. `comparison.py check` (already committed) must still
   give 16 of 33, and the parser must pass its 95-of-100 bar (see Prefilter).
3. Only then are pools pulled and controls measured, once, at that commit. A later code change is reported with the
   result before and after.

## Protested group (frozen)
The 33 rows of `end_dates.csv` whose protester matches the USAspending recipient and whose contract was running at
the estimated filing date. Their outcomes are already measured and are not re-measured: kept working 16 (9
extensions, 5 options of 6 months or less, 2 bridge awards), not kept 17. `comparison.py check` rebuilds this from the
committed CSVs and fails if it does not give 16 of 33.

Not included: the 15 task orders draft PR #3383 matched to parent contracts. Their outcomes were read under an older
rule, they are not on `main`, and adding them now would change the protested group after its outcomes were seen.
They are listed under "What this still cannot say".

## Controls
For each protested contract p, with estimated filing date F and end date in force at F written E_p:

**Pool (one pull, saved, then frozen).** `search/spending_by_award` with: awarding sub-agency = p's awarding
sub-agency (`cases.csv` `awarding`); award type code = p's award type code (from p's own award record); award amount
between half and double p's award amount; action dates in the 2 years before F. Up to 10 pages of 100, sorted by
award ID. If more remain, the set is marked `pool_truncated` and reported. The pool file and its pull date are saved;
every later step reads only the saved pool.

**Prefilter (no download).** A pool row is dropped, with its reason recorded, if it is p's own award; its recipient
name equals p's recipient; its recipient name equals any protester's name in a GAO decision published within 2 years of
F; or its own start and end dates show it was not running on F. Names are compared whole after removing punctuation
and legal suffixes (`norm_name`). Shared words such as "solutions" do not count as a match. The protester list comes
from the KMisener90 GAO decisions dataset at commit `fc0791030c6bcc2d4c4368a777ab58df4f198f6d`. No parser for it exists
yet. The protester is the name on the decision's "Matter of:" line, cut at the first line break. Before any pool is
pulled, that parser must give the protester as named in the hand-checked `case_name` of
`scripts/gao-incumbent-eval/labels.json` (same name after `norm_name`, ignoring any "d/b/a" part) for at least 95 of
those 100 decisions; the score is recorded. Below 95, the plan stops here and the parser is reviewed.

**Random order.** Remaining rows are read in order of md5(award ID + p's B-number). Nothing is read out of order.

**Eligibility (from the control's own history).** Each control's full history comes from the per-award download, as for
p. Using `end_dates.py`'s rule unchanged, the control is eligible if its end date in force on F is on or after F and
within 90 days of E_p. The control is measured from the same F as p. This gives both sides the same calendar date
and the same distance to the end date, so no pseudo filing date is needed. A download that fails after 3 tries is
recorded as `lookup_failed`, and the next candidate is read.

**Take 3, widen only if needed.** Read candidates in order until 3 are eligible or 40 have been read. If fewer than 3,
widen in this order: end-date window to 180 days; then the amount band to a quarter to four times (a new pool pull,
same rules). Every step is logged per set. A set that still has fewer than 3 keeps the controls it found.

**Each control is used once.** If a control is eligible for two protested contracts, the earlier B-number takes it, and
the other set reads its next candidate.

## Measurement (the same rule as the protested side)
`end_dates.py`'s judge() unchanged, from F: the first end-date move within 365 days of F. FPDS action type G = option,
any other = extension. Plus `run.py`'s bridge-award search (`search_after`): a new award to the same recipient, same
sub-agency, starting within 550 days after F, with bridge wording, and a different award ID. Per control:
- **kept**: an extension, an option of 6 months or less, or a bridge award;
- **not kept**: none of those (including a full option year);
- **unknown**: the history could not be read, or nothing else was found and the bridge search failed. Counted and
  reported, outside every rate. Never counted as not kept.

## Pass mark (fixed now)
- Kept-working share: protested (16 of 33) and controls (k of n decided), each with counts.
- Difference (protested minus pooled controls), with a 95% percentile bootstrap interval. The bootstrap resamples whole
  matched sets (a protested contract with its decided controls), uses 10,000 draws and seed 20261222. A set with no
  decided control is dropped from both sides and counted.
- Say "protested incumbents were kept on more often" only if the interval is entirely above 0. Say "less often" only if
  it is entirely below 0. Otherwise report "no difference detected" with the interval.
- Power, stated now: with 33 sets and about 99 controls at a 48% base, the smallest difference this design detects
  with 80% power is about 28 percentage points (normal approximation). A smaller real effect will read as "no
  difference detected".
- Reported, not used for the claim: extensions alone (excluding short options and bridges), the months added, and
  the control-side share by itself as the base rate.

## What this still cannot say
- Matched controls are not identical. Every protested contract was being recompeted; most controls may not be, and a
  recompete alone can cause extensions and bridges. A second arm, restricted to controls whose follow-on was awarded
  within 12 months, would be fairer. It is not in this plan.
- 33 protested contracts. The 15 task orders from #3383 and the 44 protests whose incumbent contract was never
  identified would need a solicitation-to-award mapping first.
- Filing dates are estimates (published date minus 100 days). The protested side's 30-days-earlier check (17 of 36)
  is not repeated for controls.
- USAspending is live. Pools are frozen at their pull date, and a re-pull later can differ.

## What changed from v1
- The "matching date" was undefined, and v1 compared the protested end date with each control's current end date.
  The current end date already includes later extensions, so extended controls would not match. Controls are now
  matched on their end date in force on the protested filing date, read from their own history.
- The pseudo filing date is gone. Measuring both sides from the same F gives the same distance to the end date.
- v1 matched protesters "in the loaded dataset" without a rule. They are now matched on normalized whole names, from
  a pinned dataset commit.
- The candidate pool is now pulled once and frozen, with a page cap and a truncation flag. A control is used only once.
- An `unknown` outcome is added; v1 would have counted a failed lookup as "nothing happened".
- Power and the case for running it are stated. The optional second control arm is dropped from this plan.

## Files
- `comparison.py`: `check` (committed, no network), `pull`, `measure`, `report` (written after review).
- `test_comparison.py`: offline tests, including the 16-of-33 rebuild.
- When run: `comparison_pools/` (saved pools, git-ignored if large), `comparison.csv` (one row per candidate read:
  matched B-number, ladder step, reason or outcome); results appended to `findings.md`.
