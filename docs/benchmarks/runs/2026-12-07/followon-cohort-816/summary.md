# Follow-on matcher replay over the stored cohort (read-only)

New matcher = `followon-match.ts` at `7249894009c4246839fe64f3ef75e66c6eccd34c` (PR #3152). Old = main `08a20d7beae80fcc6843f84a1a40c23d62943b9e`. Both ran through the same `findFollowOnAnyWinner` on the same live USAspending responses (same three-page guard). Run 2026-12-07T22:21:58.144Z to 2026-12-07T23:00:54.817Z. Nothing was written to any database; the only inputs are the 827 contract-ID pairs and the public USAspending API.

## Cohort: first 816 links (captured through 2026-12-07T04:28Z)

Class definitions: **KEEPS** = names the stored follow-on PIID; **CHANGES** = names a different PIID; **DROPS** = abstains (`unknown`, no follow-on named); **INCOMPLETE** = three-page guard hit, failed lookup, or parent not found in USAspending.

| Matcher | KEEPS | CHANGES | DROPS | INCOMPLETE | Links |
|---|---:|---:|---:|---:|---:|
| New (`72498940`) | 23 | 112 | 125 | 556 | 816 |
| Old (main `08a20d7b`) | 18 | 104 | 138 | 556 | 816 |

| Matcher | kept | lost | unknown | incomplete search | failed lookup | Links |
|---|---:|---:|---:|---:|---:|---:|
| New | 108 | 27 | 125 | 555 | 1 | 816 |
| Old | 94 | 28 | 138 | 555 | 1 | 816 |

| Class (matcher) | named a kept call | named a lost call |
|---|---:|---:|
| new KEEPS | 22 | 1 |
| new CHANGES | 86 | 26 |
| old KEEPS | 17 | 1 |
| old CHANGES | 77 | 27 |

"Named a lost call" under KEEPS or CHANGES means the matcher found that award but ruled it went to another company. If a lost call is counted as a drop, add the lost columns to DROPS.

- On searches that completed (new matcher, 260 of 816), old and new agree on the same call and award for 241 of 260 links complete under both.
- Parents not found in USAspending by PIID (counted as INCOMPLETE): 1. PIIDs that matched more than one award, where the first was used: 8.
- `keeps.csv` lists the 23 first-816 links the new matcher reproduces exactly (`predecessor_piid,followon_piid`).

## The 11 links captured later today by the old finder (reported separately)

| Predecessor | Stored follow-on | Captured (UTC) | New | Old |
|---|---|---|---|---|
| 68HE0320F0035 | 68HE0326F0063 | 2026-12-07T17:28 | KEEPS (lost 68HE0326F0063) | KEEPS (lost 68HE0326F0063) |
| 70FA4026F00000038 | 70FA9026F00000003 | 2026-12-07T18:28 | KEEPS (lost 70FA9026F00000003) | KEEPS (lost 70FA9026F00000003) |
| 70T02020F3KOIA019 | 70T05026F5500N006 | 2026-12-07T18:28 | KEEPS (lost 70T05026F5500N006) | KEEPS (lost 70T05026F5500N006) |
| 70T05026F5500N008 | 15M10226PA4700227 | 2026-12-07T19:28 | KEEPS (kept 15M10226PA4700227) | KEEPS (kept 15M10226PA4700227) |
| 70Z02325FBSX20003 | 70ZH0327FBSX00001 | 2026-12-07T19:28 | KEEPS (kept 70ZH0327FBSX00001) | KEEPS (kept 70ZH0327FBSX00001) |
| 70Z03826PA0000405 | 70Z03827PD0000002 | 2026-12-07T19:28 | KEEPS (lost 70Z03827PD0000002) | KEEPS (lost 70Z03827PD0000002) |
| 70Z08526P30044B00 | 70Z08026P20529B00 | 2026-12-07T19:28 | DROPS (unknown) | KEEPS (lost 70Z08026P20529B00) |
| 75FCMC25CJ001 | 75FCMC26F0111 | 2026-12-07T19:28 | KEEPS (lost 75FCMC26F0111) | KEEPS (lost 75FCMC26F0111) |
| 75H70625P00243 | 75H70626P00145 | 2026-12-07T20:28 | KEEPS (lost 75H70626P00145) | KEEPS (lost 75H70626P00145) |
| FA239622F0064 | FA239626FB119 | 2026-12-07T21:27 | KEEPS (lost FA239626FB119) | KEEPS (lost FA239626FB119) |
| FA239622F0068 | FA239626FB097 | 2026-12-07T21:27 | KEEPS (lost FA239626FB097) | KEEPS (lost FA239626FB097) |

| Matcher | KEEPS | CHANGES | DROPS | INCOMPLETE | Links |
|---|---:|---:|---:|---:|---:|
| New (`72498940`) | 10 | 0 | 1 | 0 | 11 |
| Old (main `08a20d7b`) | 11 | 0 | 0 | 0 | 11 |

| Matcher | kept | lost | unknown | incomplete search | failed lookup | Links |
|---|---:|---:|---:|---:|---:|---:|
| New | 2 | 8 | 1 | 0 | 0 | 11 |
| Old | 2 | 9 | 0 | 0 | 0 | 11 |

| Class (matcher) | named a kept call | named a lost call |
|---|---:|---:|
| new KEEPS | 2 | 8 |
| new CHANGES | 0 | 0 |
| old KEEPS | 2 | 9 |
| old CHANGES | 0 | 0 |

## Caveats

- **Drift.** USAspending is live. Parent end dates, award lists and recipient parents can differ from what the capture saw; the parent record here comes from USAspending by PIID, not from the production table. A different result is not by itself an error in the stored link.
- **No holdout yet.** These links are Mindy's own stored output, not labels. KEEPS means agreement with the stored link, not correctness; the stored links come from an incumbent-anchored capture and are mostly same-vendor (see the #3148 and #3150 notes). A fresh 40-case hand-labelled holdout is being prepared separately.
- **Incomplete searches** dominate: the three-page candidate guard is the subject of #3160 and is untouched here.
- This run reproduces from `run-cohort.mts` and `summarize-cohort.mts` in this folder; the input CSV is not committed.
