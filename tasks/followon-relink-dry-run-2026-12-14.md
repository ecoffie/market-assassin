# Follow-on re-link: DRY RUN (2026-12-14, #3153 / #3171)

Status: **dry run only. Nothing was written to any database.** The write path is in the script behind the apply flag and has not been run.

Script: `scripts/ops/relink-stored-followons.ts` (logic and tests: `src/lib/recompete/followon-relink.ts`, `src/lib/recompete/followon-relink.unit.test.ts`).
Finder under test: `findFollowOnAnyWinner` (`src/lib/recompete/find-followon-any.ts`, the tightened finder: #3164, #3190, #3216, #3342).

## How it was run

Database reads were `SELECT` statements against the production project "Market Assasin" (the one holding `recompete_opportunities`), exported to a snapshot outside the repo. The script's own Supabase reader was NOT exercised against production (no service-role key in this environment); the planner and the finder ran for real against the public USAspending API on the snapshot.

```
npx tsx scripts/ops/relink-stored-followons.ts --snapshot <rows.json> --unlinked-limit 500 --concurrency 3
```

With database credentials the same run is `npx tsx --env-file=.env.local scripts/ops/relink-stored-followons.ts --unlinked-limit 500`.

Differences between the snapshot and the script's own reader: the snapshot matched parent PIIDs ignoring case and punctuation (the reader matches exactly); the 500-row "unlinked" sample was drawn with `md5` in SQL (the reader uses a seeded sha256 sample).

## Counts (run with the dry-run code at commit `fd9a826c0d6e3ae05b62a1757e75f200ecabade6`, 2026-12-14; later commits touch only the test clock and the apply path)

Stored links: **1,739** (`usaspending-sync` 886, `usaspending_followon` 847, `usaspending_followon_v2` 6). Every link has its own distinct parent; every parent was found in the table.

| | rows | share |
|--|--|--|
| kept (finder names the stored award) | 129 | 7.4% |
| changed (finder names a different award) | 378 | 21.7% |
| removed (no confident follow-on) | 1,140 | 65.6% |
| lookup failed, left as stored | 92 | 5.3% |
| unresolved (parent not in table) | 0 | |

- Removed: 752 `no_confident_follow_on`, 388 `one_time_parts_order` (the #3342 rule: a repeat product buy has no follow-on).
- Lookup failed: 91 + 1 are `candidate_pool_too_large` / one transient failure. A search too big to read whole is never ranked, so these rows stay as stored and stay withheld.
- By source: `usaspending-sync` kept 92 / changed 218 / removed 547 / failed 29. `usaspending_followon` kept 36 / changed 160 / removed 588 / failed 63. `usaspending_followon_v2` kept 1 / removed 5.
- Newly linked, on a seeded sample of **500 of 67,007** expired parents with no stored link (not extrapolated): **117** newly linked, 351 still unlinked, 32 lookup failed.

## The new links do not pass the stored-link checks

The checks in `src/lib/recompete/stored-followon-checks.ts` (the ones that flagged the old links) were run on every PROPOSED new link (378 changed + 117 newly linked = 495; 485 distinct awards):

- **suspect 290 (59%)**, consistent 205, unchecked 0.
- `starts_after_parent_end` fails 266 (the new award starts more than 30 days before the parent's recorded end), `same_naics_subsector` 44, `not_duplicate` 19 (one award named as the follow-on of several parents).

The finder allows a successor that starts before the recorded end on purpose (bridge extensions move that end later), and the AG-2 finding on the old links was exactly this overlap. "Consistent" is not "right": that takes the hand check. So **this plan is not ready to apply as it stands.** The write set holds back every suspect proposal (no upsert, and its old link is left in place): an apply of this plan would be 205 upserts and 1,290 link clears, with 290 proposals held back.

## Sample: 30 changed rows (seeded, contract ids and agency only)

| # | parent (predecessor) | old follow-on (source) | new follow-on | sub-agency | outcome | sim | checks on new link |
|--|--|--|--|--|--|--|--|
| 1 | `FA701426F0037` | `FA701426F0191` (usaspending-sync) | `FA701426F0233` | Department of the Air Force | kept | 0.845 | suspect |
| 2 | `47QMCA25F0Y1Y` | `47QMCA26F1LNW` (usaspending-sync) | `47QMCA26F1M8M` | Federal Acquisition Service | kept | 0 | consistent |
| 3 | `36C24726P0474` | `36C24226N0694` (usaspending-sync) | `36C24727P0018` | Department of Veterans Affairs | kept | 1 | consistent |
| 4 | `68HE0526F0031` | `68HE0526F0182` (usaspending_followon) | `68HE0526F0106` | Environmental Protection Agency | kept | 0.491 | suspect |
| 5 | `6933A225F00246N` | `69727626F00118N` (usaspending-sync) | `6933A226F00132N` | Maritime Administration | kept | 0 | consistent |
| 6 | `70Z04026F51406B00` | `70Z04026F51421B00` (usaspending-sync) | `70Z04026F51407B00` | U.S. Coast Guard | kept | 0.864 | suspect |
| 7 | `47QMCA23F09SB` | `47QMCA26F1P3M` (usaspending-sync) | `47QMCA26F1PJJ` | Federal Acquisition Service | kept | 0.589 | consistent |
| 8 | `36C25726N0236` | `36C25726N0484` (usaspending-sync) | `36C24927N0039` | Department of Veterans Affairs | kept | 0.34 | consistent |
| 9 | `FA520926F0005` | `FA520926F0159` (usaspending-sync) | `FA524026F0037` | Department of the Air Force | lost | 0.393 | suspect |
| 10 | `FA480124F0104` | `FA480126F0039` (usaspending-sync) | `FA480126F0054` | Department of the Air Force | kept | 0.271 | suspect |
| 11 | `70RFP326FREH00022` | `15B11027F00000017` (usaspending_followon) | `70SBUR26F00000095` | Federal Prison System / Bureau of Prisons | kept | 0.412 | suspect |
| 12 | `W912QR25FA149` | `FA860126F0100` (usaspending-sync) | `W911SA26FA224` | Department of the Air Force | lost | 0.135 | suspect |
| 13 | `15F06726F0000525` | `70LGLY26FGLB00149` (usaspending_followon) | `12444026P0140` | Federal Law Enforcement Training Center | kept | 1 | suspect |
| 14 | `N0010424CLA31` | `15B21126P00000147` (usaspending_followon) | `SPE8E826V1281` | Federal Prison System / Bureau of Prisons | kept | 1 | suspect |
| 15 | `36A79726N0275` | `15B41226F00000160` (usaspending_followon) | `36A79726N0588` | Federal Prison System / Bureau of Prisons | kept | 0 | consistent |
| 16 | `70Z03823FJ0000262` | `N0001926F0185` (usaspending-sync) | `SPE4AX26F116E` | Department of the Navy | kept | 0.115 | suspect |
| 17 | `89303924FEM000321` | `1305M326F0130` (usaspending-sync) | `89303926FEM000408` | National Oceanic and Atmospheric Administration | kept | 0 | consistent |
| 18 | `N6279324F0019` | `M0026426F0082` (usaspending_followon) | `M6700126F0082` | Department of the Navy | kept | 0 | consistent |
| 19 | `W15QKN25F0418` | `W912CH26FA126` (usaspending_followon) | `W15QKN26F0121` | Department of the Army | kept | 0.411 | suspect |
| 20 | `W519TC25F2409` | `W519TC26FA328` (usaspending-sync) | `W519TC26FA521` | Department of the Army | kept | 0 | consistent |
| 21 | `W9124P24F0023` | `W91CRB26FA171` (usaspending_followon) | `W9124P26FA525` | Department of the Army | kept | 0 | consistent |
| 22 | `693JJ323F00145N` | `140MM127F0002` (usaspending_followon) | `693JJ326F00132N` | Departmental Offices | kept | 0.109 | suspect |
| 23 | `W81K0425FA180` | `15F06726F0000678` (usaspending-sync) | `W81K0426FA338` | Federal Bureau of Investigation | kept | 0.127 | consistent |
| 24 | `15UBEC26F00000411` | `15UALL26F00000702` (usaspending_followon) | `15UASH26F00000718` | Federal Prison Industries / Unicor | lost | 1 | consistent |
| 25 | `697DCK25F00689` | `697DCK27F00028` (usaspending-sync) | `697DCK26F00882` | Federal Aviation Administration | kept | 0.656 | suspect |
| 26 | `FA500025F0108` | `FA500026F0057` (usaspending-sync) | `FA500026F0081` | Department of the Air Force | kept | 0.587 | suspect |
| 27 | `N3943025F0094` | `N3943026F2003` (usaspending_followon) | `N3943026F2042` | Department of the Navy | kept | 0 | consistent |
| 28 | `47QFPA25F0017` | `47QFPA26F0013` (usaspending-sync) | `47QFPA26F0023` | Federal Acquisition Service | kept | 0 | consistent |
| 29 | `N4008426F4187` | `N4008426F4384` (usaspending-sync) | `N4008426F4471` | Department of the Navy | kept | 0.681 | suspect |
| 30 | `15F06726F0000407` | `15F06726F0001423` (usaspending-sync) | `15F06726F0001112` | Federal Bureau of Investigation | kept | 0 | consistent |

## Apply (not run, HIGH: bulk writes)

Needs Eric's explicit OK and a second reviewer. Needs the plan file and its `.meta.json` from a dry run (sha256 checked, under 48 hours old), `--expect-writes <total>`, and `--approved-by <name>`. It saves the old link values to a rollback file first, upserts the new follow-on rows, and clears old link fields with a compare-and-set on `predecessor_piid`. It never deletes a row. Production rows must be re-read after an apply; a runner "ok" is not proof.
