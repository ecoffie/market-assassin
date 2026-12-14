# Follow-on re-link: DRY RUN (2026-12-14, #3153 / #3171)

Status: **dry run only. Nothing was written to any database.** This script has no write path. The apply path is a separate, draft, HIGH-tier PR stacked on this one.

Script: `scripts/ops/relink-stored-followons.ts` (logic and tests: `src/lib/recompete/followon-relink.ts`, `src/lib/recompete/followon-relink.unit.test.ts`).
Finder under test: `findFollowOnAnyWinner` (`src/lib/recompete/find-followon-any.ts`) with the successor screen of this PR (`src/lib/recompete/successor-screen.ts`) on top of #3164, #3190, #3216, #3342.

## How it was run

Database reads were `SELECT` statements against the production project "Market Assasin" (the one holding `recompete_opportunities`), exported to a snapshot outside the repo. The script's own Supabase reader was NOT exercised against production (no service-role key in this environment); the planner and the finder ran for real against the public USAspending API on the snapshot.

```
npx tsx scripts/ops/relink-stored-followons.ts --snapshot <rows.json> --unlinked-limit 500 --concurrency 3
```

With database credentials the same run is `npx tsx --env-file=.env.local scripts/ops/relink-stored-followons.ts --unlinked-limit 500`.

Differences between the snapshot and the script's own reader: the snapshot matched parent PIIDs ignoring case and punctuation (the reader matches exactly); the 500-row "unlinked" sample was drawn with `md5` in SQL (the reader uses a seeded sha256 sample).

## Root cause of the suspect proposals (first dry run: 290 of 495 proposed links failed the stored-link checks)

`findFollowOnAnyWinner` queries USAspending for awards ending after the parent's end that were awarded from 9 months before it, then ranks them in `matchFollowOn`. Nothing in the pool query or the ranking put a lower bound on the candidate's START. So another order of the same buyer, running alongside a short (6 to 18 month) parent, scored as its "successor": 266 of the 290 suspect links started more than 30 days before the parent's recorded end, most of them against parents under 500 days long. The other 24:

- 12 named an award of different work (`same_naics_subsector`: a trailer rental followed by a PET/CT lease, a Censitrac subscription followed by a software IDIQ). `matchFollowOn` never compared work codes.
- 12 only failed `not_duplicate`: one award proposed as the follow-on of several parents, which the schema (one `predecessor_piid` per row) cannot hold. The planner now gives the award to the better match and leaves the others unlinked (`award_claimed_by_better_parent`).

The fix is in the finder, so every follow-on lookup gets it (`src/lib/recompete/successor-screen.ts`, used by `matchFollowOn` and by the stored-link checks, which therefore judge a link by the finder's own rule):

1. **Start.** A candidate may start at most 30 days before the parent's end. The one exception is measured, not assumed: on the 109 hand labels, 27 true follow-ons start earlier because a bridge extension moved the parent's end after the successor was awarded, and every one of them has a parent period of performance of at least 1,034 days and a lead of at most 18.4% of it. So an earlier start is allowed only for a parent of 1,000 days or more, and only up to 20% of that period. With the parent's start unknown an early start cannot be told from an overlap, so it is screened.
2. **Work.** A candidate must share the parent's PSC or the first three digits of its NAICS (107 of the 109 labelled follow-ons do). With no comparable code on either side there is nothing to screen on.

Replay of the hand-labelled sets through the live finder (`scripts/incumbent-eval/replay-followon-matcher.mts`), matcher on `main` (`f87a97909`) vs this branch, same cache. Columns: kept-right / false-kept / lost-right / false-lost / unknown.

| set | old | new |
|--|--|--|
| dev 109 | 49 / 1 / 26 / 2 / 29 | identical |
| post-cutoff 22 | 10 / 1 / 6 / 1 / 4 | 10 / 1 / 6 / 0 / 5 |
| holdout 47 | 18 / 0 / 13 / 0 / 15 | 17 / 0 / 13 / 0 / 16 |

Dev 109 does not change. Post-cutoff 22 is a swap, not "unchanged": `75N90025C00004` improved (the old finder called it a loss, the new one names the labelled follow-on `75N98027C00002`) and `47QDCA19C0002` got worse (the old finder named the labelled follow-on `47QPCA26F0022`, the new one says unknown). The cause is the work-code screen: the parent is NAICS 561450 / PSC R611 and the true follow-on is 541211 / DA10, so they share neither code. **That is the measured cost of the work screen: 1 true follow-on newly hidden across the 178 labelled cases (109 + 22 + 47)**, against the different-work suspect links it removes. Holdout kept-right moves 18 to 17 on `HHSD200201793432C`: the old "kept" was `75N94023F00001`, an NIH research award (NAICS 541715 / PSC AN11) for a parent in 621498 / Q201 whose label is `75D30122C15522`; the old call was the right outcome on the wrong award, and the new screen drops it. Neither version names the labelled award. All three label files are DEV/SEEN in the harness, so this is a regression check, not a release gate.

An earlier version of this record said holdout 17 to 17 and 0 to 0 and "No label moved to a worse outcome", and put the differences down to lookup noise. That was wrong: it compared against a baseline whose holdout run had one failed lookup, which hid the 18 to 17 move. The numbers above replace it.

Regression tests (`followon-successor-screen.unit.test.ts`) use six real suspect links (contract ids, agency, dates, codes and descriptions are public USAspending data; vendor names and UEIs are replaced), plus a bridge and a NAICS-reclassification positive control. All six fail on the pre-fix matcher and pass on this one. The duplicate class is covered in `followon-relink.unit.test.ts`.

## Counts after the fix (same snapshot, run at commit `515806266`, 2026-12-14; the later commit only removes the apply path and prints the strict count)

Stored links: **1,739** (`usaspending-sync` 886, `usaspending_followon` 847, `usaspending_followon_v2` 6), each with its own parent. Before the fix, in brackets.

| | rows | share | before |
|--|--|--|--|
| kept (finder names the stored award) | 77 | 4.4% | 129 |
| changed (finder names a different award) | 216 | 12.4% | 378 |
| removed | 1,354 | 77.9% | 1,140 |
| lookup failed, left as stored | 92 | 5.3% | 92 |
| unresolved (parent not in table) | 0 | | 0 |

- Removed: 958 `no_confident_follow_on`, 388 `one_time_parts_order`, 8 `award_claimed_by_better_parent`.
- Of the 129 previously kept, 53 are now removed: 52 because the award they name starts more than 30 days before the parent's end (3 of those also share neither PSC nor NAICS subsector), 1 because a better parent claims it. These are the stored links the old finder confirmed on an overlapping order.
- Lookup failed: 91 `candidate_pool_too_large` and 1 transient. A search too big to read whole is never ranked; those rows stay as stored (and withheld by the read-path guard).
- Newly linked, on a seeded sample of **500 of 67,007** expired parents with no stored link (not extrapolated): **79** newly linked (117 before), 389 still unlinked, 32 lookup failed.
- Distinct new follow-on awards proposed: 295 (485 before).

## The proposed links against the stored-link checks

295 proposed links (216 changed + 79 newly linked), checked with `stored-followon-checks.ts`, which now applies the finder's own start and work-code rule:

- **suspect 0 of 295 (0.0%)** (was 290 of 495, 58.6%), unchecked 0, consistent 295. All six checks fail 0.
- Strict reading, with no bridge allowance: **33 of 295 (11.2%)** still start more than 30 days before the parent's recorded end. Every one of them is a bridge-profile link (multi-year parent, lead within 20% of its period). The old flat check called those suspect; they are allowed by design because 25% of the hand-labelled true follow-ons look exactly like this. They are the first thing to hand-check.
- "Consistent" means only that the deterministic checks found nothing. It is not "right": that takes the hand sample. 23 of the 30 changed rows below have a similarity of 0.5 or less and rely on the same-vendor hand-off rule or the office/state bonuses.

## Sample: 30 changed rows (seeded, contract ids and agency only)

| # | parent (predecessor) | old follow-on (source) | new follow-on | sub-agency | outcome | sim | checks on new link |
|--|--|--|--|--|--|--|--|
| 1 | `47QMCA25F0Y1Y` | `47QMCA26F1LNW` (usaspending-sync) | `47QMCA26F1M8M` | Federal Acquisition Service | kept | 0 | consistent |
| 2 | `36C24726P0474` | `36C24226N0694` (usaspending-sync) | `36C24727P0018` | Department of Veterans Affairs | kept | 1 | consistent |
| 3 | `6933A225F00246N` | `69727626F00118N` (usaspending-sync) | `6933A226F00132N` | Maritime Administration | kept | 0 | consistent |
| 4 | `47QMCA23F09SB` | `47QMCA26F1P3M` (usaspending-sync) | `47QMCA26F1PJJ` | Federal Acquisition Service | kept | 0.589 | consistent |
| 5 | `36C25726N0236` | `36C25726N0484` (usaspending-sync) | `36C24927N0039` | Department of Veterans Affairs | kept | 0.34 | consistent |
| 6 | `36A79726N0275` | `15B41226F00000160` (usaspending_followon) | `36A79726N0588` | Federal Prison System / Bureau of Prisons | kept | 0 | consistent |
| 7 | `89303924FEM000321` | `1305M326F0130` (usaspending-sync) | `89303926FEM000408` | National Oceanic and Atmospheric Administration | kept | 0 | consistent |
| 8 | `N6279324F0019` | `M0026426F0082` (usaspending_followon) | `M6700126F0082` | Department of the Navy | kept | 0 | consistent |
| 9 | `W519TC25F2409` | `W519TC26FA328` (usaspending-sync) | `W519TC26FA521` | Department of the Army | kept | 0 | consistent |
| 10 | `W9124P24F0023` | `W91CRB26FA171` (usaspending_followon) | `W9124P26FA525` | Department of the Army | kept | 0 | consistent |
| 11 | `693JJ323F00145N` | `140MM127F0002` (usaspending_followon) | `693JJ326F00132N` | Departmental Offices | kept | 0.109 | consistent |
| 12 | `W81K0425FA180` | `15F06726F0000678` (usaspending-sync) | `W81K0426FA338` | Federal Bureau of Investigation | kept | 0.127 | consistent |
| 13 | `15UBEC26F00000411` | `15UALL26F00000702` (usaspending_followon) | `15UASH26F00000718` | Federal Prison Industries / Unicor | lost | 1 | consistent |
| 14 | `N3943025F0094` | `N3943026F2003` (usaspending_followon) | `N3943026F2042` | Department of the Navy | kept | 0 | consistent |
| 15 | `47QFPA25F0017` | `47QFPA26F0013` (usaspending-sync) | `47QFPA26F0023` | Federal Acquisition Service | kept | 0 | consistent |
| 16 | `15F06726F0000407` | `15F06726F0001423` (usaspending-sync) | `15F06726F0001112` | Federal Bureau of Investigation | kept | 0 | consistent |
| 17 | `47QMCA25F0YE2` | `47QMCA26F1K1L` (usaspending-sync) | `47QMCA26F1LN7` | Federal Acquisition Service | kept | 0 | consistent |
| 18 | `36C26226N0194` | `36C26227N0195` (usaspending-sync) | `36C26227N0119` | Department of Veterans Affairs | kept | 0.246 | consistent |
| 19 | `36C25026N0461` | `36C24826N0780` (usaspending_followon) | `36C25726N0462` | Department of Veterans Affairs | kept | 0 | consistent |
| 20 | `SPE8E926V0175` | `SPE8E826P0960` (usaspending_followon) | `SPE8E826P1370` | Defense Logistics Agency | kept | 0 | consistent |
| 21 | `70Z02325F76100006` | `70Z02326F79100002` (usaspending-sync) | `70Z02326F76100001` | U.S. Coast Guard | kept | 0 | consistent |
| 22 | `W912HN25FA016` | `W9126G26FA134` (usaspending_followon) | `W912EP26FA116` | Department of the Army | kept | 0 | consistent |
| 23 | `91990021F0377` | `91990026F0087` (usaspending-sync) | `91990026F0090` | Department of Education | kept | 0.348 | consistent |
| 24 | `36C24E25N0270` | `36C24E26N0232` (usaspending-sync) | `36C24E26N0228` | Department of Veterans Affairs | kept | 1 | consistent |
| 25 | `70FA5025P00000074` | `N0042126F0577` (usaspending-sync) | `FA568226P0077` | Department of the Navy | kept | 0.442 | consistent |
| 26 | `47QFSA25F0005` | `47QACA27F0014` (usaspending_followon) | `47QACA27F0016` | Federal Acquisition Service | kept | 0.546 | consistent |
| 27 | `75H71024P01131` | `75H71026P00565` (usaspending-sync) | `75H71026P00591` | Indian Health Service | lost | 0.408 | consistent |
| 28 | `33301125FSS0020` | `15DDHQ26F00000571` (usaspending_followon) | `140D0426F1029` | Drug Enforcement Administration | kept | 1 | consistent |
| 29 | `SPRDL123F0226` | `W912CH26F0361` (usaspending_followon) | `SPRDL126C0129` | Department of the Army | lost | 0.47 | consistent |
| 30 | `70Z04722F43000010` | `70ZS0727FPCNI0002` (usaspending_followon) | `70Z04726FPCNI0005` | U.S. Coast Guard | kept | 0.657 | consistent |

## Apply (not in this PR)

The write path (rollback file, upsert, compare-and-set clear, plan hash and age check) lives in a separate draft PR stacked on this one, labelled `no-auto-merge`, tier HIGH (a script that carries a write switch). It needs Eric's explicit OK and a second reviewer. This PR's script cannot write: it has no write flag and refuses `--apply` and `--go` as unknown arguments.

### Apply path (this stacked PR only)

HIGH tier: the script carries a write switch, so the release classifier labels it HIGH, which needs a second reviewer plus Eric's explicit OK. Do not merge on a green `verify` alone, and do not apply the current plan without the hand check of the bridge-profile links (33 of 295 proposed links start more than 30 days before the parent's end).

**The 295-link plan above is out of date and apply refuses it.** Reviewer B and Codex found planner bugs after it was made (the same-sub-agency and work-code checks compared the parent with itself; a stored link left as it is did not own its award; a suspect proposal could evict a confirmed link or leave its parent's second link cleared). The planner now fixes all of them, so the counts above (295 proposed, 0 suspect, 33 bridge-profile) will change, and a plan file made before the fix lacks `new_award_sub_agency` / `new_award_naics_code` and is refused with "re-run the dry run". A fresh **read-only** dry run on the fixed head is required before any apply, and the hand check of the bridge-profile links must be redone on that plan. Nothing has been re-run: no dry run and no apply has been done for these fixes.

Needs the plan file and its `.meta.json` from a dry run (sha256 checked; the plan must be format `followon-relink-plan/v3`, built from the live database (`source: "database"`, never `--snapshot`) on every stored link (`limit_links: 0`, never `--limit-links`), because ownership and contest resolution only hold over the whole population; `plan.at` must parse, must not be in the future and must be under 48 hours old; every proposed row must carry a valid `new_link_verdict`), `--expect-writes <total>`, and `--approved-by <name>`. The `.meta.json` `write_set` must match the set recomputed from the plan's rows, upserts and clears separately. Upserts are keyed on `contract_id` (USAspending's generated id) and can overwrite an existing award row, so the dry run reports how many upserts would do that (read-only; not examined with `--snapshot`) and apply refuses if the table now disagrees with that count. Before any write it saves to a rollback file the links it will clear and the rows an upsert will overwrite (and notes the rows it will create). The default output name carries a timestamp, and apply refuses to overwrite an existing rollback or result file. Then upserts the new follow-on rows and clears old link fields with a compare-and-set on `predecessor_piid` (`{count:'exact'}`, INT-005). It never deletes a row.

Held-back rules (fail closed): only a proposal with an explicit `consistent` or `unchecked` verdict is written. A proposal marked suspect is held back whole, and its parent is then left as stored end to end: its old link and its second stored link are not cleared and its old award stays reserved against every other parent. A stored link left as it is (`lookup_failed`, `unresolved`, or a held-back replacement) owns its award: another parent proposing that award is blocked (`award_owned_by_unresolved_link`), and a blocked parent's own stored award is owned in turn, to a fixed point. The write set reports `held_back_suspect` and `held_back_owned`. Production rows must be re-verified afterwards; a runner "ok" is not proof.
