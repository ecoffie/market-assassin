---
name: research-study
description: Run a Mindy Institute case study end to end (idea, measurement, reproducible script, charts, review, publish). Use when starting, continuing or finishing any study in docs/research/RESEARCH-LEDGER.md, or when a session finds a surprising number worth a case study.
---

# research-study

How a Mindy Institute case study goes from idea to published, so no session re-derives the process.

**Why we do this.** Studies (1) reveal opportunities for Mindy customers, for example that DoD awards are invisible
in USAspending for about three months, and (2) make Mindy a thought leader through case studies people share.
A study is only worth publishing if a customer could act on it and every number survives a hostile check.

## Hard limits (never relax)

- Study authors and reviewers never merge, deploy to production, or change production env vars or flags
  (CLAUDE.md rule 15). Only the release controller merges, and only under CLAUDE.md and the release-train gates
  (below); the controller needs no study-specific exception.
- Never `--no-verify`. Never run two pushes at once.
- No customer data in this public repo: no emails, phones, customer names. Scan before committing.
- Never request another credential. Never contact customers (CLAUDE.md rule 8).
- Publishing needs proof in Mindy and Eric's approval. A session never approves its own study.

## 1. Ledger first

`docs/research/RESEARCH-LEDGER.md` is the one list of studies. Read it before starting anything new.

Statuses, in order: **idea** -> **measuring** -> **drafted** -> **proving in Mindy** -> **ready for Eric** -> **published**
(also `parked`, `null result`). Every session that touches a study does both:

1. Add or update its table row (finding so far, what is left, where the files are).
2. Add a dated `- YYYY-MM-DD:` line at the top of the Log.

Unfinished studies stay in the ledger with "what's left" filled in, so a later session can finish them.
Real examples: DoD announcements (`docs/research/dod-announcements/findings.md`), recompete timing
(`docs/research/recompete-timing/paper-draft.md`), model benchmark (`docs/benchmarks/GOVCON-BENCH-LEDGER.md`).

## 1b. Plan & SQL freeze gate (before any data is pulled)

Every study plan (`plan.md`, `plan-v2.md`) and read-only sample query (`*.sql`) must pass these five checks before
requesting review:

1. **Exhaustive outcome partition (one predicate, Step-0 errors).**
   - Put error handling first, never at the last step: every external lookup or download declares its retry count and
     exact failure label (`lookup_failed`) and aborts immediately—never falling through to a heuristic fallback or
     silently becoming `not_found` / `unknown`.
   - Define one named predicate (`P` vs `not P`), never two loose prose clauses meant to be complements.
   - Check the full truth table: `{0, 1, >1, error}` for every lookup/split step (with explicit iteration order and
     anchored regex) and `{every date/state bucket} × {P, not P}` for outcomes. No row may land in two outcomes or none.
2. **Explicit metric spec for every rate and median.**
   - List `(numerator, denominator, underlying field/meaning, min-n gate, interval)` for every reported figure,
     including sub-rates (e.g., option-exercise share gated on `kept_on >= 30`, not `live_at_Q >= 30`) and every median
     (same `n >= 10` gate across every table).
   - Never pool populations whose underlying date or measurement field differs (e.g., contract PoP end vs vehicle
     ordering-period end). Keep them in separate tables with the caveat printed directly above the secondary table.
   - Never quietly relax a v1 threshold after seeing v1 counts: keep v1's bar as the full-sample/headline tier and add
     a clearly labelled lower tier (e.g., `30–99: small sample`, `<30: counts only`).
3. **Deterministic SQL & leakage control.**
   - Never use `OFFSET` across two separate points in time to build disjoint samples on a mutating table. Export all
     eligible keys with rank, drop prior keys explicitly, and report drift.
   - Every `DISTINCT ON`, `ORDER BY`, `row_number()`, and `.sort()` must end in a provably unique, non-null tie-breaker
     (verify the column exists in `supabase/migrations/`), and sort numeric tokens numerically.
   - Define both raw-key overlap and resolved-entity overlap (`v1_overlap`): excluded from every holdout rate and median,
     not backfilled, count reported.
4. **Order of work (blinding).** State explicitly: plan passes review -> scoring script written, tested on prior/synthetic
   data, committed and pushed -> fresh/holdout data pulled -> single run at the recorded commit. Any later code edit is
   reported as a deviation with before/after numbers.
5. **3-counterexample self-test in the PR body.** Before pinging a reviewer, trace (a) one boundary date/value, (b) one
   mid-pipeline lookup/download failure, and (c) one live-DB mutation or duplicate-entity case through your own rules.

## 2. Data rules

- Every number links to its source file or script. Put the link next to the number.
- Unknown is never zero (CLAUDE.md rule 5, `docs/agents/data-integrity.md`). Say "not visible yet", not "0".
- De-duplicate repeated records before counting. DoD reposts: 946 of 1,015 became 848 of 911 after counting each
  contract plus amount once. Report the de-duplicated figure.
- Never sum multiple-award ceilings that repeat across announcements (MDA SHIELD's $151B appeared twice). One
  paragraph parsed to $49 trillion. Publish counts and matched obligations, not summed announced values.
- Check warehouse coverage before calling a gap real. The FY2015 lesson: warehouse transactions start 2015-10-01,
  so FY2015 matched only 4.1%. Leave such years out of trend charts until explained.
- Cross-check one surprising number against a second public source. Live USAspending API is reachable (for
  example `spending_over_time`); the DoD cliff was confirmed that way.
- No claim about a competitor without a source.
- Match rules and windows (for example "contract number plus 30 days") go in the caveats, with the date measured.

## 3. Data access

- BigQuery `market-assasin.usaspending.awards` is transaction grain (65M rows, not distinct awards) and read-only.
  Run it through Codex Local only. Never request another credential.
- Production database reads need Eric's go. Check `sam_api_cache` / our DB / BigQuery before any live SAM call
  (CLAUDE.md rule 6).
- The public USAspending API is fine to call.

## 4. Plan checks before review

A study plan states its rules before the data is seen, and Antigravity (agy) reviews it before anything runs. Do
these six checks first, so the review finds real problems instead of gaps the author could have closed. (Learned
on the Study 4 v2 plan, 2026-12-21, PR #3542: agy needed two rounds to find gaps these checks would have caught.)

1. **Write the code first, on already-seen data only.** Code the plan against the earlier sample, or a small pilot
   that is then left out (never the holdout).
   Every choice the code makes that the plan does not state goes into the plan: order of tries, tie-breaks, what an
   ambiguous match does, which of several qualifying rows counts, what an error does.
2. **Table the outcomes.** Write the outcomes as a grid of their conditions and check that every case lands in
   exactly one. Write "no X" as the exact negation of "X", with the same definition.
3. **Diff against the previous plan.** List every threshold, window and rule that differs from it, with the reason in
   the plan. Never lower a bar after seeing that the data falls short of it.
4. **Check the data source.** For each query, ask whether the table can change between runs. If it can, make the
   sample independent of row position (exclude seen rows by value, not by OFFSET) and break every ordering tie on a
   unique key.
5. **Re-read the whole plan after every revision.** Not just the changed lines. Search for each term you redefined
   and every cross-reference ("next point", "below").
6. **Fresh reader, other model family.** Send it to agy and ask what a coder would have to guess. Freeze the plan,
   then commit the analysis code, and only then pull the holdout.

## 5. Make it reproducible

- Put a script under `scripts/<study>/` (examples: `scripts/dod-announcements/score.mts`,
  `scripts/incumbent-eval/run-eval.mts`) that reads the saved inputs and writes a JSON of the headline numbers
  (example: `docs/research/dod-announcements/score.json`). Findings cite that JSON, not a chat transcript.
- Save inputs under `docs/research/<study>/` (CSV/JSON, gzip if large). Hand labels go in a labels JSON.
- Add a unit test for the scoring logic. Use fixed dates (`vi.setSystemTime` or an injected `now`), see
  `scripts/audit-test-clock.mjs`.
- Write `findings.md` in the study folder: inputs, what the data shows, who it matters to, caveats, still to do.

## 6. Charts

- Charts publish on the GovCon-Bench dashboard artifact. Load the `dataviz` skill first.
- Always: a legend, a table view of the same data, no dual axis, readable in light and dark.
- Never chart an unproven dollar total (see the ceiling rule above). Counts and match rates are safe.

## 7. Release path

1. Work on a branch in your own worktree. Commit with the session trailers.
2. Push only through the pre-push gate. The full gate takes 10-20 minutes: run it in the background and wait.
   One push at a time. Never rewrite `core.hooksPath` (one-off: `git -c core.hooksPath="$PWD/.githooks" push`).
3. Open a DRAFT PR.
4. Independent review by Codex Local or agy. Reviewer is never the author.
5. The release controller (Max) alone may merge, following the applicable `CLAUDE.md` rules and the release-train gates in
   `docs/agents/release-trains.md`: an independent review of the exact head commit, a green `verify` on that head, and
   Eric's explicit approval wherever policy requires it. Study authors and reviewers do not merge.
6. Before publishing: prove the finding in Mindy (live behaviour or Mindy's own data), set the ledger row to
   **ready for Eric**, and wait for Eric's approval. Only then **published**. Publication approval is separate from
   PR merge authority: merging a PR does not publish a study, and Eric's publication approval does not merge a PR.

## Checklist

- [ ] Read the ledger; row exists or added; dated Log line written
- [ ] Plan & SQL pass the 5-point freeze gate (truth table, metric tuples, deterministic SQL, order of work, 3 counterexamples)
- [ ] Every number links to a script or file; unknowns not shown as zero
- [ ] Duplicates removed; shared ceilings not summed; warehouse coverage checked
- [ ] One surprising number cross-checked on a second public source
- [ ] Plan passed the six plan checks (§4) before agy review; analysis code committed before any holdout pull
- [ ] Script writes the headline JSON; unit test uses fixed dates
- [ ] `findings.md` has caveats and "still to do"
- [ ] Charts have legend and table view; no dual axis; no unproven dollars
- [ ] No emails, phones or customer data in the diff
- [ ] Pushed through the gate; draft PR; independent review done
- [ ] Proven in Mindy and Eric approved before status says published
