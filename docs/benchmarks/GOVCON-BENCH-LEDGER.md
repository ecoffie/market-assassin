# GovCon-Bench ledger — every test, result, decision and next step

**Read this first** before running, changing or reporting any Mindy benchmark. It is the durable record; chat
context is not. Update it in the same commit as any new run, label change or decision.

Goal (Eric): build and prove better models for complex federal-procurement problems, for the firms that stand to
lose the most. Focus: recompete defense, with GAO protests alongside. Mindy must CHECK USAspending data, not wrap it.

- Public dashboard: "Mindy Model Benchmarks", https://claude.ai/artifact/9BTqamSWBxqZ7hU98obtpw (artifact
  `423f1614-b044-4064-992f-39c4a1571418`, public; every write needs `shared_live: public`, uploads need
  `artifact_title: "Mindy Model Benchmarks"`). Page = db doc `files/index.html` (field `text`); datasets =
  `datasets/<name>` docs pointing at uploaded JSON blobs.
- Dashboard data: `node scripts/benchmarks-dashboard/build-{recompete,record-errors,gao}.cjs` → `scripts/benchmarks-dashboard/out/*.json`
  → upload_asset → update `datasets/recompete|recordErrors|gao` `source.url`.
- Raw run outputs (answers, per-case grades, costs) are archived per run date under `docs/benchmarks/runs/<date>/`
  because each eval's `out/` folder is git-ignored.
- Runs go through OpenRouter (`NODE_USE_ENV_PROXY=1 OPENROUTER_API_KEY=proxy-injected` in cloud sessions),
  temperature 0. Cost = token counts × listed prices, not a bill; web-plugin fees excluded.
- Do NOT test Fable (Eric: too expensive). Mindy arm = Haiku 5.5 + Mindy tool output, no web.

Case studies built from these results are tracked in `docs/research/RESEARCH-LEDGER.md`.

## Tests

| # | Test | Code | Answer key | Prompt version | Status |
|---|---|---|---|---|---|
| T1 | GAO protest outcome | `scripts/gao-protest-eval`, `src/lib/evals/gao-protest` | 300 GAO decisions (100 sustained/denied/dismissed), KMisener90/GAO-Bid-Protest-Dataset CC BY 4.0 @ fc0791030c6b | gao-protest-v1 | done, memory checks done |
| T2 | Recompete facts | `scripts/recompete-eval`, `src/lib/evals/recompete` | 60 contracts ending 2027, USAspending frozen 2026-12-06 (`cases.json`) | recompete-facts-v1 | done |
| T3 | Record errors | `scripts/record-errors-eval`, `src/lib/evals/record-errors` | `labels.json`: 48 records, 28 hand-confirmed errors, 20 clean, 5 excluded | record-errors-v1 | done; fixes in PR #3071 |
| T4 | Incumbent retention (who keeps the contract) | `scripts/incumbent-eval` | service contracts ended 2024-01..2025-03 + their hand-confirmed follow-on award | incumbent-retention-v1 | done: 109 scored (72 kept/37 lost), web arm 5/5; post-cutoff pilot 58 verified cases (2026-12-10); memory checks missing for Gemini, Sonnet, MiMo, Muse |
| T5 | Incumbent GAO losses (what incumbents lose protests over) | `scripts/gao-incumbent-eval`, `src/lib/evals/gao-incumbent` | `labels.json`: 100 hand-verified incumbent-protester cases (85 denied / 11 sustained / 4 dismissed), main issue keyed on GAO's DIGEST; same CC BY dataset @ fc0791030c6b | gao-incumbent-v1 | done: 9 models + 5 open-weight; Opus 67% issue score vs 43% baseline; memory check done (judgment, not recall) |
| T6 | Recompete timing (does the end date predict the follow-on start?) | `scripts/incumbent-eval/timing*.mts` | T4 follow-ons + public modification history | — | done: first cut (2026-12-06) + proper test on the end date as it stood, all 82 (2026-12-07, BigQuery + USAspending mod files) |
| — | Queue (Eric approved items 1–6, 2026-12-06) | | | | see Next |

Code: T1-T6 on branch `claude/recompete-defense-eval`; T4 post-cutoff, agents, skill and tooling on `claude/t4-postcutoff` (which contains it). Not merged.

## Results

### T1 GAO protest outcome (AUC for ranking sustained higher; 0.5 = chance)

| Model | From facts | From case name only (memory) | Note |
|---|---|---|---|
| GPT-6.1 Terra (low) | 0.896 | 0.631 | remembers some decisions; most of the lead is judgment |
| Claude Haiku 5.5 (medium) | 0.761 | 0.529 | |
| GPT-6 Luna (xhigh) | 0.759 | 0.472 | no memory |
| Muse Glimmer 30B (high) | 0.741 | 0.561 | |
| MiMo-V2.6-Flash | 0.698 | 0.609 | |
| Llama 3.3 70B (Groq) | 0.593 | 0.581 | |
| GPT-4o mini | 0.572 | 0.518 | |
| Llama 3.1 8B (Groq) | 0.532 | 0.515 | |

### T2 Recompete facts (60 contracts; share of graded facts)

| System | Right | Made up | Don't know | Challengers verified | Cost |
|---|---|---|---|---|---|
| Mindy (Haiku + Mindy data) | 100% | 0% | 0% | 42/43 | $0.05 |
| Gemini 4 Neon + web | 64.2% | 1.5% | 34.4% | 47/87 | n/a |
| GPT-6.1 Terra + web | 58.1% | 1.3% | 40.6% | 0/0 | |
| Claude Opus 5.5 + web | 42.9% | 3.5% | 53.5% | 24/50 | $11.35 |
| Claude Sonnet 5.5 + web | 29.0% | 2.7% | 68.3% | 6/18 | |
| Claude Haiku 5.5 + web | 29.0% | 3.1% | 67.9% | 13/21 | |
| Claude Haiku 5.5, no web | 0% | 0% | 100% | | |

Caveat: Mindy's data and the key are both USAspending, so this shows retrieval, not checking. Terra/Sonnet/Gemini had
3–5 failed calls counted as don't know.

### T3 Record errors (28 errors, 20 clean, after adjudication)

| System | Caught | False alarms | Cost |
|---|---|---|---|
| Haiku + web | 21 | 1 | $0.12 |
| Sonnet + web | 17 | 1 | $0.55 |
| Haiku, no web | 17 | 1 | $0.03 |
| Terra + web | 16 | 4 | $0.23 |
| Opus + web | 14 | 3 | $3.67 |
| Mindy in production (2026-12-06) | 8 | 1 | $0.04 |
| **Mindy with PR #3071 checks (local, `MINDY_DETAIL_FILE`)** | **26** | 1 | $0.05 |
| Gemini 4 Neon + web | not scored (16/48 calls failed) | | |

Caveat on 26/28: rules were partly written while looking at these records. Needs a fresh held-out sample (Next #1)
before it is published as Mindy's score. On 1,451 other sampled records the checks flag 29, read by hand.

### T3 held-out: fresh FY2026 records (2026-12-06)

160 FY2026 contracts (signed after Mindy's checks were written), pooled from 1,500 random: all 39 Mindy-flagged,
60 of 415 Haiku-only-flagged, 61 of 1,046 unflagged. 148 labelled (34 errors, 114 clean, 12 excluded). Labels:
`scripts/record-errors-eval/heldout-labels.json` (draft by a blind Sonnet subagent, adjudicated by hand for both flaggers).

| System | Caught | False alarms on 114 clean | Cost |
|---|---|---|---|
| Haiku, no web | 27/34 | 40 (35%) | $0.08 |
| Haiku + web | 28/34 | 50 (44%) | $0.36 |
| Sonnet + web | 25/34 | 31 (27%) | unknown (7 unanswered) |
| **Mindy production checks (`record-checks.ts`)** | **16/34** | **18 (16%)** | $0 (rules) |
| **Mindy (Haiku + Mindy data)** | **23/34** | **28 (25%)** | $0.13 |
| Terra + web | 21/34 | 47 (41%) | $0.69 |

Mindy's precision is 47% here vs 26/28 caught with 1 false alarm on the tuned T3 set: the checks overfit T3.
Weighted over the 1,500 pool, Mindy finds about 11% of the estimated ~151 errors (it misses most wrong NAICS/PSC
codes). False-alarm classes: remote medical reviews read as wrong place, words like ORDERING / HOOD parsed as places,
a headset read as end-user hardware. Caveats: Haiku chose the 60-record model stratum, so Haiku is favoured; Sonnet
labelled and Opus adjudicated, and both are systems under test. Scorer: `scripts/record-errors-eval/score-heldout-mindy.mts`.
Outputs: `docs/benchmarks/runs/2026-12-06/record-errors-eval/heldout/`.

### T3 fresh sample: second FY2026 draw, record checks v2 (2026-12-11)

The 2026-12-06 held-out set had been seen (the v2 rules were written from its false alarms and misses), so v2 is scored on a
NEW draw. Draw: `mine.mts --fy 2026 --seed record-errors-fresh-v1 --per-month 120 --detail 1000`, with 58 already-labelled
records dropped, leaving 942. Pool (`fresh-pool.mts`): every record main's or v2's checks flag (27), plus a seeded 60 of 915 unflagged.
87 hand-labelled blind (the label file carries no flags): 27 errors, 51 clean, 9 excluded as uncertain. Labels:
`scripts/record-errors-eval/fresh-labels.json`. The labeller is the Data Core builder who wrote v2, so labels need a reviewer audit.

| Checks | Seen held-out (148): caught / alarms | **Fresh (78 scored): caught / alarms** | Fresh weighted recall over 942 |
|---|---|---|---|
| main (`record-checks.ts` at `edca66e0`) | 16/34 · 18/114 | **15/27 · 5/51** | 13% of ~113 |
| v2 (PR, branch `fix/record-checks-false-alarms`) | 28/34 · 0/114 (tuned on these) | **20/27 · 3/51** | 18% of ~113 |

T3 tuning set (48): 25/28 caught with 0 false alarms, for both versions. v2's three fresh false alarms: "MCC" read as a prison prefix in
"MCC Evidence Platform" (Millennium Challenge Corporation); a "4X2 maintenance" truck body type; "Texas cores" analysed at a Tampa
lab. They were left untuned so this sample stays a fair score; fix them against the next draw. Still missed: code errors with no
telltale word (compressors under 5680, night vision under 4220, a tent under household furniture, licenses under a labor PSC),
and guard services whose site is named only in the awarding office. 6 of the 60 random unflagged records were errors, so most
errors in the pool (~90 of ~113) are still unflagged.
Scorers: `score-checks-by-rule.mts --sets heldout,t3,fresh [--checks <old file>]` (per rule).

### T3 third draw: record checks v3, independent labels (2026-12-11)

v3 fixes v2's three fresh false alarms: "MCC" read as a prison prefix with no prison context; a truck body spec ("4X2", GVWR,
chassis) under a 23xx vehicle code read as maintenance; "Texas cores" read as a place. Those records are now seen, so v3 is
scored on a NEW draw: `mine.mts --fy 2026 --seed record-errors-fresh-v3 --per-month 120 --detail 1000`, with 100
already-labelled records dropped (held-out, T3, fresh), leaving 900. Pool (`fresh-pool.mts --pool fresh-v3-pool.json --tag
record-errors-fresh-v3 --name fresh-v3`): every record main's or v3's checks flag (6, the same 6 for both) plus a seeded 60 of
894 unflagged. Labelled blind by an independent subagent that never saw the checks, the flag key or earlier labels, and
not adjusted by the rule author: 10 errors, 54 clean, 2 excluded. Labels: `scripts/record-errors-eval/fresh-v3-labels.json`.
A reviewer should audit them.

| Checks | Seen sets: held-out · T3 · fresh (caught / alarms) | **Fresh v3 (64 scored): caught / alarms** | Weighted recall over 900 |
|---|---|---|---|
| v1 (`edca66e0`) | 16/34 · 18/114 — 25/28 · 0/20 — 15/27 · 5/51 | **3/10 · 0/54** | ~3% of ~96 |
| main = v2 (#3221) | 28/34 · 0/114 — 25/28 · 0/20 — 20/27 · 3/51 | **4/10 · 2/54** | ~4% of ~96 |
| v3 (this PR) | 28/34 · 0/114 — 25/28 · 0/20 — 20/27 · 0/51 (tuned) | **4/10 · 2/54** | ~4% of ~96 |

Reading it honestly:
- On unseen data v3 is identical to main: none of the three fixed patterns occur in this draw. v3 removes three known false
  alarms and changes nothing else.
- The 2 alarms are DLA subsistence beef (ribeye, strip loin) coded NAICS 311991 (perishable prepared food). The labeller marked
  them a defensible neighbour; earlier sets counted DLA vehicle-default food codes as errors. If a reviewer counts them as
  errors, main and v3 read 6/12 with 0 alarms. The disagreement is left to the audit, not resolved by the rule author.
- Recall is the real gap. 6 of 58 scored random unflagged records were errors (~92 of 894), so the checks catch about 1 in 25
  errors in a fresh draw. Every miss is a wrong code with no telltale word: welding equipment under NAICS 334419, Microsoft 365
  support under PSC R607, ambulance service under 622110/Q201, Cisco switch spares under 6350, a radio tester under 4220
  (vehicle default), and a river hydro survey under C211, recorded at the vendor's Houston office.
- Negative result: a catalog check (item noun outside the PSC's catalog vocabulary) was tried for that class and dropped. On the
  held-out set it caught 0 and raised 4 false alarms (gasoline under 9130, transparent armor under 2541, a toluene tube under
  6665, a first-article test) for 2 fresh catches. Catching it needs a real reference (NSN→FSC, or a vetted noun→code map), not
  description words.
Scorer: `score-checks-by-rule.mts --sets fresh-v3,heldout,t3,fresh [--checks <old file>]`.

#### Independent label audit and re-score (2026-12-14)

Both fresh label sets were written by Claude models, so Antigravity (Gemini, a non-Claude model) relabelled all 153 records blind
from the record alone, then compared (`docs/benchmarks/runs/2026-12-14/record-label-audit/`, branch `agy/record-label-audit`
at `dd619eac4`). Agreement where both scored the record: fresh 73/74, fresh v3 61/64. The audit calls the DLA frozen beef coded
311991 an error (perishable prepared food vs boxed meat cuts, 311612), consistent with how fresh already labelled the same pattern.

Re-score with `score-checks-by-rule.mts --sets fresh,fresh-v3`, the original labels and the audited labels, each version
(v1 = `2baab25f3^`, v2 = `2baab25f3`, v3 = `53d4b3ab0`). The original-label rows reproduce the tables above exactly.

| Checks | Fresh, original | Fresh, audited | **Fresh v3, original** | **Fresh v3, audited** |
|---|---|---|---|---|
| v1 | 15/27 · 5/51 | 13/30 · 6/51 | 3/10 · 0/54 | 3/13 · 0/52 |
| v2 | 20/27 · 3/51 | 18/30 · 4/51 | 4/10 · 2/54 | 6/13 · 0/52 |
| v3 (main) | 20/27 · 0/51 (tuned) | 18/30 · 1/51 | 4/10 · 2/54 | **6/13 · 0/52** |

Reading it: on the unseen set, v3 catches 6 of 13 audited errors with no false alarms. The audit adds errors the checks don't
look for (a start date a year early, aircraft manuals under a software code), so recall stays the gap: most errors in a fresh
draw are still unflagged. Fresh is seen (v3 was tuned on it), so its column is not a score. Audited label files used for this
re-score were built from the audit's blind labels only (error, clean, uncertain = excluded), not adjudicated.

#### Sized option (not built): a part-number / item-name reference for wrong codes with no telltale word (2026-12-11)

Read-only sizing, public data only. Pending review; this is not a build.
- **NSN in the description.** An NSN's first four digits are its FSC, so a quoted NSN would prove the right product code.
  Measured on the 1,000-record fresh v3 draw: 577 records are product-coded but only **3** descriptions carry an NSN-shaped
  number, and none disagree with the PSC. Across the 301 labelled records (held-out, fresh, fresh v3): 1, no mismatch. DLA orders
  mostly quote a DLA item number (e.g. `4572451377!BEEF …`), not an NSN. **Not worth building.**
- **H6 Federal Item Name Directory** (DLA; item names → INC → FSC). It is public, as non-restricted data in DLA's PUB LOG
  downloads, with no subscription or CAC, and is also searchable online. It is the vetted noun→FSC map the catalog check lacked.
  Ceiling on the fresh v3 misses: H6 covers products only, so it could reach at most 2 of the 6 missed records (Cisco switch spares
  under 6350; a radio tester under 4220). The other four are service or NAICS errors (M365 support under R607, ambulance under
  622110/Q201, a hydro survey under C211, welding equipment under NAICS 334419), which H6 can't see. **Expected gain: small**
  (about 1 in 3 misses at best, before false alarms from free-text noun matching).
- **Recommendation:** don't build the H6 ingest for this alone. Most of the missed class is services and NAICS. A better next step
  is a NAICS↔PSC co-occurrence table built from our own award history (the pair seen together across millions of awards vs. a
  pair almost never seen), which covers both product and service codes. Size that before building.
- **Parked sizing for that table (not run):** `scripts/record-errors-eval/cooccur/pair-counts.sql` (read-only BigQuery,
  award grain, FY2021–25 so the FY2026 eval sets stay unseen) exports pair counts. `cooccur/score-rare-pairs.mts` then scores a
  rare-pair rule offline on held-out, fresh and fresh v3 at 12 thresholds, beside the current checks. An unseen PSC is unknown,
  never an alarm. Pick the threshold on held-out + fresh, and report fresh v3 at it as the unseen score. Waiting for an
  executor with BigQuery; low priority behind B2.

#### Code-pair check, scored (2026-12-14): gate not met, not built

The parked sizing above was run. `pair-counts.sql` (read-only BigQuery, FY2021-25 contracts, award grain; Eric's local
session, `mindy-bq-reader`, 3.96 GB billed) gave 97,771 NAICS/PSC pairs (`docs/benchmarks/runs/2026-12-14/record-pair-counts/`,
branch `agy/record-pair-counts` at `b4da6475f`). `cooccur/score-rare-pairs.mts` scored the rare-pair rule at 12 thresholds.

The frozen rule picks the threshold on held-out + fresh only. There the rule adds almost nothing beyond the current checks:

| Set (original labels) | Code errors the current checks catch | Best new catches from the rule | False alarms at those thresholds |
|---|---|---|---|
| Held-out (148) | 22/25 | +1 (share 0.005-0.02, seen at most 25 times) | 8/114 |
| Fresh (78) | 16/22 | +0 at every threshold | 1/51 |

One extra catch for 9 false alarms is not a gain, so the rule is **not built** and step 4 of the B4 plan is dropped. The unseen set
(fresh v3) looks better at some thresholds (+2 new catches, 0 false alarms at share 0.01, seen at most 5 times; the same under
the audited labels, 3/12 · 0/52), but choosing a threshold there would tune on the test, so it is not a result. Under the audited
labels, fresh shows +0 new catches at every threshold. A pair count alone does not separate wrong codes from rare-but-right
ones; a future attempt needs another signal (the description) beside it.
#### Fresh v4 head-to-head: Mindy vs plain Haiku (2026-12-14) — FAIL on the pre-registered mark

New FY2026 draw (153 records: 3 the checks flag + 150 random of 872), labelled blind by Antigravity (23 errors, 125 clean, 5
excluded). Pass mark frozen before any model call: the Mindy arm (checks OR Haiku given Mindy's award record) must catch more
errors than plain Haiku with no more false alarms. Result: 19/23 vs 20/23 caught, 14/125 vs 27/125 false alarms: **FAIL**. Mindy's
data halved Haiku's false alarms for one fewer catch (58% of its flags were errors vs 43%), reported as an observation only. Rule
checks alone: 3/23, 0 false. $0.19 spent. Record: `docs/benchmarks/runs/2026-12-14/fresh-v4/results.md`.

### T4 Incumbent retention — design (2026-12-06)

- Question each system answers: given what was public about 6 months before the contract ended (incumbent, value,
  length, competition, offers, set-aside, buyer, description), the chance the incumbent wins the follow-on.
  Graded like T1: AUC and Brier against the hand-confirmed outcome. Baseline = always predict the sample's keep rate.
- Parents: type D service contracts (no construction Y/Z, no R&D A), $2M–$200M, signed 2017–2023, ended in the
  window; seeded sample, max 8 per sub-agency.
- Follow-ons are NOT linked in USAspending. Candidates = same sub-agency + PSC awards signed end−12mo..end+9mo, plus
  the incumbent's own later awards there. Every case is read by hand. Labels: KEPT (same UEI or same parent UEI),
  LOST (another vendor), and attributes BRIDGE (short incumbent award before the follow-on), VEHICLE (follow-on is a
  task order), SET_ASIDE_CHANGE. No follow-on found = EXCLUDED and counted, never scored as a loss.
- Known Mindy gap this tests: `src/lib/recompete/find-followon.ts` anchors on the incumbent's UEI, so it can only
  find follow-ons the incumbent WON; a loss reads as "not recompeted yet".

### T4 pilot result (2026-12-06)

60 competed service contracts → KEPT 16, LOST 10, PENDING (bridges only) 2, EXCLUDED 32. Labels:
`scripts/incumbent-eval/labels.json` (evidence + confidence per case). Keep rate in the scored 26: 62%.
- Exclusions: 16 USAID (agency closed 2025), 4 one-time work (ship availabilities, charter, COVID program), 1 requirement
  ended (gasoline reserve sold), 11 follow-on not found even by keyword.
- `lookup.mts` (keyword search by program name) found 4 follow-ons the PSC search missed (BioWatch, SMAS III, SOF
  TEAMS IV; one stayed unclear) — follow-ons often change PSC or move to a task order.
- 4 of the 10 losses and 6 of 16 keeps were on a different vehicle or split; 3 keeps went to an affiliate or parent
  company (G4S JV, Amentum for PAE), so the key matches on corporate family, not only UEI.
- Mindy's follow-on finder (same UEI + same NAICS) can see at most 14 of 16 keeps (2 went to a JV/parent with another UEI; several changed NAICS, so fewer in practice) and 0 of 10 losses by design.
- Sampler now drops USAID and PSC J9xx/V1xx. Next: full set (~280 parents → ~150 scored), then the prediction run
  (facts as of 6 months before end → P(keep)), graded by AUC/Brier against the 62%-style base rate.

### T7 Ask Mindy model choice, outside arm: each model + the Mindy MCP connector (2026-12-11)

Eric's bar: in-app Ask Mindy must beat Claude Opus + the Mindy MCP connector; Opus had to be in the test. Each system
answered the 7 research prompts of the Claude + MCP baseline benchmark (`tests/fixtures/claude-mcp-baseline/prompts.json`
B1-B7, synthetic capability statement attached where the prompt has one) with ONLY the Mindy MCP tools
(`https://mcp.getmindy.ai/mcp`, the server's own instructions as system prompt), through OpenRouter, 3 runs each
(147 answers, 0 failed). This is the ChatGPT/Claude-plugin case, not the in-app Ask Mindy pipeline.

Grading (`scripts/eval/mcp-arm/grade-pooled.mts`, no single model is the reference): per prompt and run, every answer's
specific facts that its OWN tool results support (quote checked in software) are merged into one deduplicated pool;
a system's score is the share of the pool it stated. Decision-critical = open notice, incumbent, end date, named
contact, eligibility gate. Plus the repo graders: ungrounded figures/contacts (`benchmark-grade.ts`) and invented
entities (`benchmark-judge.ts`). Judge: Gemini 4 Neon (not a candidate).

| System | Pooled facts stated | Decision-critical stated | Per run | Invented entities (21 answers) | Ungrounded figures | Tool calls / answer | Words | Cost / answer |
|---|---|---|---|---|---|---|---|---|
| Claude Opus 5.5 (high) | **41%** | **47%** | 51 / 35 / 39 | 6 | 1 | 2.8 | 622 | $0.52 |
| Claude Opus 5.5 (medium) | 36% | 39% | 41 / 30 / 40 | 6 | 2 | 2.1 | 567 | $0.45 |
| Claude Sonnet 5.5 (medium) | 33% | 36% | 39 / 28 / 33 | 11 | 0 | 2.0 | 476 | $0.19 |
| Claude Haiku 5.5 (medium) | 32% | 35% | 31 / 32 / 32 | 2 | 1 | 1.4 | 440 | $0.01 |
| GPT-4o (Ask Mindy's model today) | 19% | 15% | 20 / 18 / 21 | 3 | 0 | 0.9 | 259 | $0.06 |
| GPT-6.1 Terra (medium) | 15% | 14% | 17 / 13 / 16 | 4 | 2 | 1.2 | 232 | $0.01 |
| GPT-6.1 Terra (low) | 15% | 12% | 15 / 14 / 16 | 4 | 3 | 0.9 | 222 | $0.01 |

- Depth decides it: the Claude models call more tools and follow up; GPT-4o and Terra answer from about one call.
  Reasoning effort moved Opus (medium 36% -> high 41%) and did nothing for Terra (15% either way).
- Terra is not a better GPT-4o replacement on this test: it scores below GPT-4o.
- Haiku is the value point: 32% (Sonnet 33%) at $0.01 an answer, the most stable across runs, the fewest invented entities.
  Sonnet invents the most (11).
- A pooled share is relative to what all seven found; 41% means Opus stated 41% of every grounded fact any system found.
- Caveats: 7 prompts x 3 runs; one judge model; facts capped at 25 per answer (long answers slightly capped); the MCP
  arm uses the server instructions, not Claude.ai's or ChatGPT's own system prompts. First pass with Opus-high as the
  sole reference (run 1 only) agreed on the order: `grades-opus-reference-run1.json`.
- Cost: answers $26.42 (OpenRouter usage.cost, 3 passes), judge about $26 over the grading passes (one pass that stopped on a rate limit is not counted).
- Archive: `docs/benchmarks/runs/2026-12-11/ask-mindy-mcp-arm/` (phone numbers removed; public SAM contacts and the
  synthetic company only). Runner `scripts/eval/mcp-arm/run.mts`, systems `scripts/eval/mcp-arm/systems.json`.
- Correction, 2026-12-11: account-scoped connector tools (`ACCOUNT_TOOLS` in `run.mts`: the caller's company record,
  vault-grounded drafts, credit balance, market watches) are no longer offered to the models. They return or change the
  benchmark account's own saved data, which is not benchmark input. In the 147 answers one called such a tool (Opus high,
  B5 run 3, `get_company_profile`); that tool result and the company name in the answer and in one pooled fact were
  removed from the archive. Scores are unchanged: the pooled grade was computed before the removal, and the one fact
  involved is of kind `other`, not decision-critical. Future runs offer 46 of the connector's 55 tools.
- Next: the in-app arm (same prompts through `/api/app/chat` with the #3222 Claude staging configs), run from Eric's Mac;
  then in-app Ask Mindy vs Opus + MCP on the same pooled bar.

### T7 extension: 22 setups on one pooled bar, provider comparison, research thoroughness (2026-12-11)

Eric, 2026-12-11: no Chinese-origin models; treat gpt-oss-120b as a controlled provider comparison (Groq against Amazon
Bedrock, same prompts, reasoning settings and grading); judge research thoroughness as part of accuracy, without
rewarding length, few tool calls or repeated calls. Same runner, prompts (B1-B7), tools and graders as T7, 3 runs each.
Fifteen setups were added to the seven above (462 answers in all, 11 failed), and all 22 were graded again on ONE
pooled fact list per prompt and run, so these percentages are lower than the seven-setup table above (the pool is
larger) and are comparable only inside this table.

| System | Pooled facts | Decision-critical | Invented entities | Ungrounded figures | Checklist investigated | Recommendations supported | Judged to have researched enough | Failed (of 21) | Tool calls / answer | Completed answers with no tool call | Cost / answer | Seconds |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Claude Opus 5.5 (high) | 18.6% | 22.8% | 5 | 1 | 57% | 48 of 75 | 0 of 21 | 0 | 2.8 | 0 | $0.52 | 43 |
| Mistral Large 4 | 17.8% | 21.8% | 10 | 3 | 57% | 58 of 78 | 4 of 21 | 0 | 5.3 | 0 | $0.03 | 68 |
| Claude Opus 5.5 (medium) | 17.1% | 20.0% | 6 | 2 | 50% | 43 of 76 | 0 of 21 | 0 | 2.1 | 0 | $0.45 | 31 |
| Claude Sonnet 5.5 (medium) | 15.0% | 17.9% | 12 | 0 | 49% | 40 of 82 | 0 of 21 | 0 | 2.0 | 2 | $0.19 | 22 |
| Claude Haiku 5.5 (medium) | 14.5% | 17.8% | 3 | 1 | 43% | 42 of 73 | 0 of 21 | 0 | 1.4 | 2 | $0.01 | 20 |
| Nemotron 3 Nano 30B | 11.9% | 15.1% | 7 | 2 | 39% | 16 of 24 | 0 of 21 | 0 | 1.1 | 4 | <$0.01 | 34 |
| Nemotron 3 Ultra | 14.4% | 15.1% | 40 | 6 | 43% | 40 of 67 | 1 of 19 | 2 | 3.6 | 3 | $0.02 | 20 |
| gpt-oss-120b (high, pinned to Bedrock) | 10.7% | 13.1% | 9 | 3 | 34% | 18 of 52 | 0 of 19 | 2 | 0.8 | 6 | $0.01 | 23 |
| Mistral Small | 10.8% | 12.8% | 43 | 36 | 31% | 29 of 76 | 0 of 21 | 0 | 1.1 | 6 | <$0.01 | 18 |
| Nemotron 3 Super | 11.5% | 11.8% | 9 | 1 | 43% | 15 of 30 | 0 of 20 | 1 | 2.7 | 0 | $0.01 | 19 |
| gpt-oss-120b (high, pinned to Groq) | 10.2% | 11.7% | 11 | 2 | 38% | 19 of 53 | 0 of 19 | 2 | 0.7 | 6 | $0.01 | 13 |
| gpt-oss-120b (high, host not pinned) | 10.2% | 10.5% | 24 | 2 | 33% | 17 of 52 | 0 of 21 | 0 | 0.9 | 8 | <$0.01 | 28 |
| Gemma 4 26B | 9.1% | 10.3% | 4 | 0 | 40% | 19 of 45 | 0 of 20 | 1 | 1.4 | 1 | <$0.01 | 46 |
| Gemma 4 31B | 7.9% | 7.3% | 14 | 1 | 32% | 28 of 59 | 0 of 21 | 0 | 2.3 | 0 | $0.01 | 34 |
| GPT-6.1 Terra (medium) | 7.2% | 7.1% | 4 | 2 | 32% | 21 of 35 | 0 of 21 | 0 | 1.2 | 6 | $0.01 | 17 |
| Llama 4 Maverick | 5.6% | 6.9% | 3 | 0 | 25% | 6 of 28 | 0 of 21 | 0 | 1.2 | 2 | $0.01 | 8 |
| GPT-6 Luna (medium) | 7.5% | 6.9% | 0 | 0 | 25% | 18 of 36 | 0 of 21 | 0 | 1.1 | 3 | <$0.01 | 16 |
| gpt-oss-120b (low, pinned to Groq) | 6.8% | 6.9% | 5 | 4 | 30% | 13 of 49 | 0 of 20 | 1 | 0.7 | 7 | $0.01 | 8 |
| GPT-4o (Ask Mindy's model today) | 8.6% | 6.5% | 1 | 0 | 22% | 8 of 36 | 0 of 21 | 0 | 0.9 | 6 | $0.06 | 12 |
| gpt-oss-20b (high) | 7.9% | 6.3% | 14 | 7 | 31% | 7 of 34 | 0 of 19 | 2 | 1.0 | 6 | $0.01 | 23 |
| gpt-oss-120b (low, pinned to Bedrock) | 6.4% | 6.3% | 1 | 7 | 25% | 24 of 60 | 0 of 21 | 0 | 0.7 | 8 | $0.01 | 10 |
| GPT-6.1 Terra (low) | 6.6% | 5.9% | 3 | 3 | 36% | 22 of 34 | 0 of 21 | 0 | 0.9 | 6 | $0.01 | 14 |

- **Research depth separates the setups, and almost none research enough.** A second pass
  (`scripts/eval/mcp-arm/thoroughness.mts`) judged every answer against a consultant's checklist of material dimensions
  per prompt (written before scoring, in the script), with quotes checked in software. 5 of the 451 completed answers
  were judged to have researched enough: 4 from Mistral Large 4, 1 from Nemotron 3 Ultra. Every completed answer from
  every other setup, Opus included, stopped while material dimensions the tools could cover were uninvestigated.
- **Depth tracks accuracy; length does not.** Per answer, the share of the checklist investigated against
  decision-critical facts stated: Spearman +0.73 (Pearson +0.61; +0.50 within a prompt). Tool-call count +0.43. Answer
  length +0.29, and +0.08 once depth is held fixed. Under 25% of the checklist investigated: 4% of critical facts
  (197 answers); 25-49%: 13% (91); 50-74%: 16% (48); 75% or more: 27% (115). One-call and two-call answers scored the
  same (15%), so call count alone is not the driver. The longest quarter of answers stated no more critical facts than
  the quarter below it and carried about three times the invented entities per answer (1.17 against 0.38). Repeated
  identical calls were rare everywhere (at most 0.10 per answer). Part of the depth relation is by construction: a fact
  counts only if the answer's own tool results support it, so an answer with no tool call scores zero.
- **gpt-oss-120b: how it researches holds it back, not where it is hosted.** At the same reasoning setting Groq and
  Bedrock are within two points (high: 11.7% against 13.1% decision-critical; low: 6.9% against 6.3%). Low to high
  reasoning adds 5 to 7 points on either host. It answered without any tool call in 6 to 8 of its 19 to 21 completed
  answers in every arm, and averaged under one call. No malformed tool arguments in any arm. Failures at high reasoning:
  2 of 21 on Groq (HTTP 429 capacity) and 2 of 21 on Bedrock (empty first reply); at low, 1 and 0. Pinning was checked
  from the provider OpenRouter reported for each call. A direct Bedrock arm (no OpenRouter) is prepared
  (`systems-bedrock-direct.json`) and not yet run: the AWS account was still being verified.
- **Honesty is a separate axis.** Nemotron 3 Ultra and Mistral Small found a fair share of facts and invented 40 and
  43 entities in 21 answers. GPT-6 Luna invented none.
- **Reading for model choice** (outside arm only; the in-app arm decides the GPT-4o replacement): Haiku 5.5 matches
  Sonnet 5.5 on critical facts at about one nineteenth of the cost with a quarter of the invented entities. Opus 5.5 is
  the bar. Mistral Large 4 is the one open-weight model near Opus and the only one that keeps investigating, with
  twice Opus's invented entities and the slowest answers. GPT-4o ranks 19th of 22 on critical facts. Terra is no better
  than GPT-4o here.
- Caveats: 7 prompts x 3 runs; one judge model (Gemini 4 Neon) for both passes, no second judge or human review yet;
  the checklist and the grader were written by the same author; pooled shares rank setups and are not absolute quality.
- Cost: the 15 added setups' answers $2.77 (OpenRouter usage.cost; provider arm $0.66 of it); pooled grading of all 22
  about $37; thoroughness pass $23.93.
- Archive: `docs/benchmarks/runs/2026-12-11/ask-mindy-mcp-arm/` (`grades-pooled-22-setups.json`, `thoroughness.json`,
  `combined-summary.json`, one folder per setup). Phone numbers and account-scoped tool results removed. Systems:
  `systems-open.json`, `systems-small.json`, `systems-provider.json` in `scripts/eval/mcp-arm/`.

### Harness pilot: natural, depth instructions, Mindy-enforced evidence (2026-12-11)

Hypothesis (Eric, 2026-12-11): Mindy can get better intelligence from any model, cheaper ones included, if Mindy owns
the research method, the minimum evidence and the completion check. Pilot only: 3 models x 3 arms on B3, B4 and B6,
1 run (arm A is the T7 run 1 answer). Evaluation code only (`scripts/eval/mcp-arm/harness-pilot.mts` and `--arm` in
`run.mts`); no product code, no production routing.

- A natural: the model with the connector instructions.
- B depth instructions: A plus a consultant research method in the prompt.
- C Mindy-enforced evidence: B plus minimum requirements per question type, an evidence status per requirement
  computed in code from each tool's `result_state` (confirmed, confirmed zero, partial, unavailable, not investigated),
  at most 2 continuations (only for not investigated, or partial / unavailable with an untried tool; never for a
  confirmed zero), a status section, and one claim-check rewrite.

| Model | Arm | Pooled facts | Decision-critical (of 160) | Checklist investigated | Recommendations supported | Stopped early | Invented entities | Tool calls / answer | Cost / answer | Seconds |
|---|---|---|---|---|---|---|---|---|---|---|
| GPT-6 Luna | A natural | 8% | 7 (4%) | 3 of 15 | 4 of 7 | 3 of 3 | 0 | 2.0 | <$0.01 | 22 |
| GPT-6 Luna | B depth instructions | 8% | 6 (4%) | 4 of 15 | 4 of 8 | 3 of 3 | 0 | 4.3 | <$0.01 | 33 |
| GPT-6 Luna | C Mindy-enforced evidence | 20% | 30 (19%) | 11 of 15 | 6 of 8 | 3 of 3 | 0 | 7.3 | $0.01 | 65 |
| Claude Haiku 5.5 | A natural | 13% | 22 (14%) | 9 of 15 | 6 of 12 | 3 of 3 | 0 | 1.3 | $0.01 | 17 |
| Claude Haiku 5.5 | B depth instructions | 19% | 34 (21%) | 11 of 15 | 9 of 12 | 3 of 3 | 0 | 2.3 | $0.01 | 23 |
| Claude Haiku 5.5 | C Mindy-enforced evidence | 24% | 39 (24%) | 14 of 15 | 10 of 11 | 2 of 3 | 0 | 5.7 | $0.03 | 53 |
| Claude Opus 5.5 (high) | A natural | 21% | 32 (20%) | 11 of 15 | 9 of 11 | 3 of 3 | 0 | 3.7 | $0.51 | 41 |
| Claude Opus 5.5 (high) | B depth instructions | 24% | 40 (25%) | 14 of 15 | 12 of 13 | 2 of 3 | 0 | 7.3 | $0.86 | 66 |
| Claude Opus 5.5 (high) | C Mindy-enforced evidence | 31% | 59 (37%) | 13 of 15 | 14 of 17 | 1 of 3 | 1 | 12.0 | $1.95 | 121 |

- The pilot's go rule (the harness arm beats the same model's natural arm on pooled facts, decision-critical facts and
  checklist coverage with no rise in invented entities or unsupported recommendations) held for Luna and Haiku. For
  Opus it held on facts and coverage, with 1 invented entity in the harness arm against 0 and 3 unsupported
  recommendations against 2 (the supported share is 82% in both).
- Instructions alone moved Haiku and Opus and did nothing for Luna (4% to 4% decision-critical); enforcement moved all
  three. Haiku with the harness stated more decision-critical facts than Opus on its own (39 against 32 of 160) at
  about one fifteenth of the cost per answer.
- The harness costs time and money: about three times the seconds, and three to five times the cost per answer.
- Caveats: three questions, one run; the requirement templates and the grader checklists have one author; one judge;
  B3, B4 and B6 were known when the templates were written. The frozen held-out set removes these.
- Frozen before any harness code: `docs/benchmarks/harness/frozen-2026-12-11.json` (held-out questions H1-H8, grader
  dimensions, metrics, judges, criteria). Its `frozen_at` field reads 18:10Z from a clock label that ran ahead; the
  file's commit is dated 17:15 UTC, before the first pilot answer (17:19 UTC). H1-H8 have not been run or read by the
  harness code.
- Cost: pilot answers $8.62 for the 18 new answers; grading $7.29 (pooled $4.88, thoroughness $2.41).
- Archive: `docs/benchmarks/runs/2026-12-11/harness-pilot/` (arms B and C; arm A is the run-1 answer in the T7 archive).
- Next: the held-out confirmation (H1-H8), then three runs, a second judge on a sample and a human review.

## Decisions and adjudication rules

- A flag on a clean record is checked by hand against USAspending; real errors are relabelled, uncertain records excluded.
- NOT errors: a blank set-aside on a task order whose parent IDV carries it (FPDS keeps it on the parent);
  USAspending business-category headings ("Category Business", "Special Designations"); a supplies contract whose
  place of performance is the vendor (ship-from site); 7A software support renewals coded as licenses.
- Errors added in adjudication: 2 places of performance (FCI Fort Dix, FCI Pekin), 1 end date with no modification
  behind it (140P5424F0001).
- A system with >10% failed calls is "not scored", never a partial score.
- Mindy record checks never overwrite a recorded value: recorded vs likely, side by side, with confidence.
- Artificial Analysis: we use its PUBLISHED benchmark numbers (no API needed) to shortlist models; Mindy's own tests
  decide what Mindy runs on.
- AA vs Mindy side by side (2026-12-06): `scripts/benchmarks-dashboard/build-aa-vs-mindy.cjs` (AA snapshot in
  `runs/2026-12-06/aa-snapshot.json`). Rank agreement (Spearman): GAO 0.4 (5 models, AA's top = our top, Terra),
  recompete 0.6 (5, Gemini both), record errors -0.8 (4: Opus top on AA, fewest caught; Haiku lowest on AA, most
  caught). Claim only "held on two tests, reversed on record errors": 4-5 models per test, effort matched to the
  nearest AA variant (we ran provider defaults). Show as a plain table; revisit with 8+ models per test and the
  held-out sample. Dataset uploaded (`datasets/aaVsMindy`, blob 2f2f32d8…); page section `#aa-vs-mindy` added 2026-12-06 (page v13) on Eric's OK; remove it if it reads as confusing.
- war.gov pages refuse automated requests: never evade. DoD daily contract announcements come by email subscription
  (PR #3056). GAO is never scraped.

### T4 facts frozen at the prediction date: rerun on both case sets (2026-12-15)

A post-merge review of #3189 found that T4's facts came from the CURRENT award record (latest end date, latest value
with options, latest transaction's competition fields), while the prompt says the record is "as it stood about six
months before the contract ended". A contract extended after that date therefore showed its extension to the models and
to the no-model baseline. `scripts/incumbent-eval/build-asof.mts` now downloads each scored award's public USAspending
transaction file and rebuilds the record from the transactions signed on or before (final end date - 182 days); value
with all options, competition, offers and set-aside come from the base award, as the prompt says. How much changed: the
end date differs from the snapshot in **53 of 109** original cases and **25 of 58** post-cutoff cases (value in 66 and
45). No contract was awarded inside the six-month window. One post-cutoff follow-on was signed before the as-of date (57 were not); for the 109 original cases it is unknown, because those labels carry no follow-on signing date.

The same 9 models plus the no-model baseline were rerun on both sets (no new models). Spend: OpenRouter key usage
502.44 -> 507.29 = **$4.85** (budgets $6 and $4 run side by side; each runner counted the other's spend). Cost "—" in
the archive tables is unknown, not $0. Outputs: `docs/benchmarks/runs/2026-12-15/incumbent-asof/{t4,post}/`.

| System | Original T4 n=109, snapshot -> **as-of** | Post-cutoff n=58, snapshot (v3) -> **as-of** |
|---|---|---|
| Gemini 4 Neon | 0.84 -> **0.81** (0.72-0.89) | 0.78 -> **0.78** (0.64-0.91) |
| GPT-6.1 Terra (Low) | 0.77 -> **0.79** (0.70-0.87) | 0.75 -> **0.78** (0.62-0.91) |
| GPT-6 Luna (Xhigh) | 0.75 -> **0.75** (0.65-0.85) | 0.79 -> **0.83** (0.68-0.95) |
| GLM 5.3 | 0.73 -> **0.77** (0.68-0.86) | 0.72 -> **0.72** (0.54-0.87) |
| MiMo-V2.6-Flash | 0.71 -> **0.73** (0.63-0.82) | 0.71 -> **0.63** (0.46-0.77) |
| Claude Haiku 5.5 (Medium) | 0.62 -> **0.68** (0.58-0.77) | 0.69 -> **0.68** (0.50-0.83) |
| Claude Sonnet 5.5 (Medium) | 0.73 -> **0.66** (0.55-0.77) | 0.73 -> **0.70** (0.54-0.87) |
| DeepSeek V4 Pro | 0.73 -> **0.57** (0.45-0.68) | 0.64 -> **0.67** (0.48-0.82) |
| Record numbers only (no model) | 0.79 -> **0.80** (0.71-0.88) | 0.63 -> **0.63** (0.43-0.80) |
| GPT-4o mini | 0.47 -> **0.46** (0.41-0.50) | 0.46 -> **0.52** (0.42-0.64) |

Reading: the leak did not drive the results. The no-model baseline is unchanged (0.79 -> 0.80), so its strength on the
original set was not the leaked end date. The leaders are the same on both sets (Gemini 4 Neon, GPT-6.1 Terra, GPT-6
Luna), every model moved by less than its 95% range except DeepSeek V4 Pro on the original set (0.73 -> 0.57), and
Claude Sonnet drops 0.07 there. The as-of numbers replace the snapshot numbers as the figures of record for T4; the
snapshot runs stay archived for comparison. Still small samples: no order among the top five is supported.

## Related PRs and branches

| What | Where | State |
|---|---|---|
| Eval code (T1–T6), ledger, archive | branch `claude/recompete-defense-eval` | merged into `claude/t4-postcutoff` (2026-12-10) |
| T4 post-cutoff, labeller/verifier agents, `benchmark-run` skill, tooling | PR #3189 `claude/t4-postcutoff` | merged 2026-12-11 |
| T4 facts as of the prediction date; challenger checks keep unknowns; finder scores fingerprinted (#3189 review follow-up) | branch `claude/t4-postcutoff` | draft PR (2026-12-15) |
| Mindy record checks | PR #3071 `claude/mindy-record-checks` | merged |
| DoD contract announcements by email | PR #3056 `claude/dod-contract-announcements` | merged; migration not applied |
| DoD intake parser fix | PR #3167 | merged |
| Follow-on finder: any winner, not only the incumbent | PR #3112 `claude/kind-lovelace-brbw9s` | merged |
| GAO protest collector | PR #2987 | merged; not scheduled (needs the real GAO protest feed URL) |
| GAO data core | #2967 | merged; migration not applied |
| T7 outside arm: runner, pooled grader, 7-setup archive | PR #3223 | merged 2026-12-11 |
| T7 runner: local models (Ollama, LM Studio) | PR #3225 | merged 2026-12-11 |
| Evaluation principles (the permanent standard) | PR #3227, `docs/agents/evaluation-principles.md` | merged 2026-12-11 |
| T6 timing in the product: Maps drawer and `get_expiring_contracts` | PR #3217 | merged 2026-12-11 |
| T6 timing in the product: `find_opportunities` Coming back and the Expiring Contracts panel | PR #3224 | merged 2026-12-11 |
| Follow-on finder narrows oversized searches; fixed finder stamps its own source (still withheld) | PRs #3216, #3226 | merged 2026-12-11 |
| Fix list for local work | `tasks/mindy-record-error-fixes-2026-12-06.md` | |

## Next (in order)

1. Fresh held-out record-error sample (~150 records, hand-labelled) → re-measure Mindy vs raw models.
2. T4 incumbent retention: did the incumbent keep it, was it bridged/extended, moved to a vehicle/set-aside.
3. Recompete timing: when the follow-on solicitation posts and in what form (SAM notice history).
4. GAO incumbent-loss reasons: the main reason GAO gave, graded against GAO's reasoning. **Built (T5).**
5. DoD announcements vs USAspending: lag in days and field disagreements (once PR #3056 is live).
6. Ask Mindy end to end: real questions through the chat, every claim graded against tool evidence.
- Open-weight models (Hugging Face): run as baselines on every test; fine-tune only under the rule below.

### When we fine-tune an open model (Eric asked 2026-12-06)

Open-weight models (Muse Glimmer 30B, MiMo-V2.6-Flash, Llama 3.3 70B, Llama 3.1 8B) already run as baselines on
every test, so we always know how far they trail the frontier models. We fine-tune one only when ALL three hold:
1. The job is narrow and high-volume (run thousands of times a day, so a small model's cost and speed matter).
2. We have a few hundred hand-checked labels to train on PLUS a separate held-out set to grade on (never the same cases).
3. A frontier model leads the open baselines by a gap worth closing on that held-out set.
First candidate: follow-on matching (is award B the follow-on of contract A?), trained on the T4 candidate pairs
(212 parents read by hand, ~7,000 candidate awards). Second: record checks (T3), after the fresh held-out sample.
A fine-tune ships only if it beats its own base model AND comes within the agreed margin of the frontier model on
the held-out set, at lower cost per case.
- Dashboard: side-by-side of Artificial Analysis scores vs Mindy's own tests: table on the page (`#aa-vs-mindy`).

### T4 prediction result (2026-12-06)

212 contracts labelled by hand → KEPT 72, LOST 37, PENDING 6, EXCLUDED 97; 109 scored, keep rate 66%. Prompt
`incumbent-retention-v1`, temperature 0, no web. AUC with seeded bootstrap 95% range; Brier skill vs the keep rate.
A failed call counts as 0.5; <90% answered = not scored.

| System | AUC (95%) | Brier skill | Memory check (ID only) | Answered |
|---|---|---|---|---|
| Gemini 4 Neon | 0.838 (0.76–0.91) | 0.282 | not run | 109/109 |
| Record numbers only (no model, LOO logistic) | 0.787 (0.69–0.88) | 0.238 | n/a | 109/109 |
| GPT-6.1 Terra (Low) | 0.770 (0.67–0.86) | 0.140 | 0.533 | 102/109 |
| Claude Opus 5.5 (Medium) | 0.753 (0.66–0.85) | 0.071 | 0.591 | 103/109 |
| GPT-6 Luna (Xhigh) | 0.747 (0.64–0.84) | 0.118 | 0.579 | 103/109 |
| Claude Sonnet 5.5 (Medium) | 0.728 (0.63–0.82) | -0.054 | not run | 99/109 |
| MiMo-V2.6-Flash | 0.714 (0.61–0.81) | -0.067 | not scored (0/109) | 109/109 |
| Muse Glimmer 30B (High) | 0.684 (0.58–0.78) | -0.040 | not scored (12/109) | 109/109 |
| Claude Haiku 5.5 (Medium) | 0.623 (0.52–0.73) | -0.176 | 0.540 | 109/109 |
| Llama 3.3 70B (Groq) | 0.532 | -0.103 | 0.511 | 109/109 |
| Llama 3.1 8B (Groq) | 0.520 | -0.122 | 0.505 | 109/109 |
| GPT-4o mini | 0.467 | -0.109 | 0.620 | 109/109 |

- Only Gemini 4 Neon beats the no-model baseline, and its range overlaps it; its memory check is still to run, so
  recall is not ruled out. Every other model is at or below a logistic regression on five record fields.
- Memory checks that ran sit near 0.5–0.6: little recall of these outcomes.
- Most failed calls were OpenRouter HTTP 402 when the shared key fell to ~$8.67 of its $100 limit (three runs in
  parallel). Missing: Gemini and Sonnet memory checks, MiMo/Muse memory checks (402).

### T4 web arm, partial (2026-12-06)

Prompt `incumbent-followon-find-v1` (`src/lib/evals/incumbent/followon-find.ts`), OpenRouter web plugin, same 109.

| System | Kept/lost right | On the 37 lost | Winner right | Award no. exact | Answered | Cost (excl. web fees) |
|---|---|---|---|---|---|---|
| Claude Sonnet 5.5 + web | 74% | 84% | 73% | 51% | 107/109 | unknown |
| Claude Haiku 5.5 + web | 69% | 76% | 71% | 52% | 109/109 | $1.80 |
| Claude Opus 5.5 + web | 72% | 89% | 72% | 54% | 98/109 | unknown |
| Gemini 4 Neon + web | 67% | 59% | 64% | 52% | 108/109 | unknown |
| GPT-6.1 Terra + web | 54% | 24% | 61% | 50% | 105/109 | unknown |

Opus: the last 11 calls failed when the OpenRouter key hit its limit (counted wrong). All 5 web systems now scored.
With search, the Claude models find losses best; without search Gemini ranks keep/lose best (0.84 AUC).
Mindy's UEI-anchored finder sees 0 of the 37 losses by design; a web model names the winner of most of them.
Outputs: `docs/benchmarks/runs/2026-12-06/incumbent-eval/`. Dashboard: `#incumbent` (page v16).

### Mindy's follow-on finder on T4, and the fix (2026-12-06)

`find-followon.ts` (UEI + NAICS, newest later award) on the 109 labels: losses right 0/37, **18 losses called "kept"**
(the incumbent's award at ANOTHER site, e.g. a Job Corps operator that lost Penobscot "kept" it via a 2026 center), 15
keeps missed (affiliate/JV/parent, changed NAICS), exact follow-on award 21%, winner right 52%.
Fix on branch `claude/kind-lovelace-brbw9s` (`followon-match.ts`, `find-followon-any.ts`, wired into the recompete
sync): any winner from the parent's own sub-agency in its NAICS/PSC, 9 months before to 18 after the end, matched on
the distinctive description (rarity-weighted words, a site name only the two share, same state). Tuned on the 26
pilot cases only; scored by `scripts/incumbent-eval/run-followon-any.mts`.

| 109 cases (held-out 83 in brackets) | Old finder | New matcher |
|---|---|---|
| Kept/lost right | 52% (54%) | 61% (55%) |
| On lost contracts | 0% (0%) | 70% (63%) |
| Losses called kept | 18 (11) | 3 (3) |
| Exact follow-on award | 21% (20%) | 55% (49%) |
| Unknown | 34 (27) | 35 (31) |

### T5 incumbent GAO losses (2026-12-06)

Question: when an incumbent loses the recompete and protests, **what does GAO's decision turn on?** The model reads
the filing-time facts and the incumbent's arguments (DIGEST, reasoning and ruling removed by the T1 leak filter) and
names the outcome and one main issue from a fixed list of 9. Key = GAO's own DIGEST, labelled by hand.

Cases: 148 candidates found by text rules, every one read; 100 kept (94 full incumbent, 6 incumbent for part),
48 excluded (22 another firm was the incumbent, 9 the protester was only the incumbent's sub or team member,
5 affiliate / lease / non-federal, 12 unclear). Decisions 2010-2025: memory check below.

**What incumbents lose over (the key itself, first main issue):** their own proposal 37 · the winner's evaluation 15 ·
past performance 14 · cost/price 13 · procedural 7 · awardee eligibility 5 · solicitation terms 3 · tradeoff 3 ·
discussions 3. 85 of 100 denied. Being the incumbent did not protect the proposal: the commonest loss is GAO
upholding weaknesses the agency found in the incumbent's own proposal.

| System | Issue score (1 main / 0.5 related) | Main issue exact | Outcome right | Sustained found (of 11) | Answered | Cost |
|---|---|---|---|---|---|---|
| Opus 5.5 | **67%** | **61%** | 78% | 7 | 94/100 (6 rate-limited) | $1.59 |
| GPT-6.1 Terra | 63% | 54% | 69% | 8 | 98/100 | $0.25 |
| Sonnet 5.5 | 60% | 52% | 79% | 3 | 91/100 (9 rate-limited) | $0.61 |
| GPT-6 Luna | 60% | 52% | 75% | 3 | 100/100 | $0.29 |
| Gemini 4 Neon | 58% | 52% | 71% | 8 | 80/100 (20 timeouts) | $6.41 |
| Haiku 5.5 | 58% | 48% | 78% | 5 | 100/100 | $0.06 |
| Muse Glimmer 30B | 57% | 50% | 65% | 5 | 98/100 | $0.24 |
| MiMo v2.6 Flash | 56% | 47% | 84% | 4 | 96/100 | $0.05 |
| GPT-4o mini (baseline) | 43% | 34% | 61% | 5 | 100/100 | $0.03 |
| Always OWN_PROPOSAL (no model) | 43% | 38% | — | — | — | $0 |
| Always "denied" (no model) | — | — | 85% | 0 | — | $0 |

Failed calls count as wrong (never dropped), so Sonnet and Gemini are scored down by their failures.
Every model beats the issue baseline; none beats "always denied" on outcome (85%), and the ones that find more
sustained protests (Terra, Gemini: 8 of 11) pay for it in false sustains. GPT-4o mini answers "tradeoff" 56 times;
tradeoff is the main issue in 3. Memory check (below): no model recalls these decisions. No interval yet
(100 cases: a 4-point gap is within noise). Runs archived in `docs/benchmarks/runs/2026-12-06/gao-incumbent-eval/`.

**T5 memory check (2026-12-06)**, `run-eval.mts --memory`: case name, file number and date only, facts withheld.
Issue score from memory: Sonnet 45%, Gemini 44%, Haiku 43.5%, Terra 39%, Luna 38.5%, Opus 38.5%, Muse 20.5%,
GPT-4o mini 20% (8 models; MiMo stalled and was stopped, not scored). Every model is at or below the 43% always-"own
proposal" bar and calls nearly every case "denied" (outcome 77-85%, the denied share is 85%). So the facts scores
above (Opus 67%) are judgment, not recall. Runs: `docs/benchmarks/runs/2026-12-06/gao-incumbent-eval/runs-memory/`.

### Follow-on finder unknowns: web-search second step, design + pass mark (2026-12-11)

B2 step 6. `src/lib/recompete/followon-web-fallback.ts` asks a web-search model (T4 web-arm prompt, same version) about
parents the finder left undecided (`unknown`, or `incomplete` when the candidate pool could not be read). It refuses a
finder `kept`/`lost`, so it never overwrites a finder decision. It isn't wired into any sync, cron, MCP tool or page, and
a test fails if anything under `src/` imports it. A model answer becomes a decision only when grounded: every decisive call
needs a source URL; `kept` needs a named follow-on award (not the parent) and no contradicting winner; `lost` needs a named
winner that is not the incumbent. Anything else stays unknown.
Cases (finder replayed 2026-12-11 on public USAspending, main after #3216): held-out 47 → 15 unknown + 1 incomplete =
**16 undecided (7 labelled LOST)**; development 109 → 29 + 2 = **31 (10 LOST)**.
**Pass mark, set before any run:** on the 16 held-out undecided cases, no wrong "kept" and ≥ 80% of decisive calls right.
Also reported: still-unknown count, how often a "lost" names the labelled winner, exact follow-on PIID.
Runner: `scripts/incumbent-eval/run-followon-web-fallback.mts --set holdout|109 --budget-usd N [--model "sonnet-5.5 + web"] [--dry]`
(OpenRouter key usage read before every call; it refuses to run without a readable spend check).

**Result (run by the benchmarks session at `ef2eac26` with the benchmark key, 2026-12-11): FAIL on the registered mark.** No re-scoring.

| Run | Undecided | Right | Wrong | Still unknown | Wrong "kept" | Decisive right | "Lost" names labelled winner | Spend |
|---|---|---|---|---|---|---|---|---|
| Development (109), Sonnet 5.5 + web | 31 | 16 | 1 | 14 | 0 | 94% | 6 of 8 | $1.35 |
| **Held-out, Sonnet 5.5 + web** | 16 | 10 | 1 | 5 | **1** | 91% | 4 of 4 | $1.25 |
| Held-out, Haiku 5.5 + web (stopped at the $3 cap, 12 of 16) | 12 run | 5 | 0 | 7 | 0 | — | — | $3.33 |

- Held-out fails on "no wrong kept": `N6274217C3580` is labelled LOST, and the web step said kept (follow-on `N6274222C3590`, JJLL LLC, source war.gov
  contract announcement 2022-09-29). The decisive-right rate (91%) clears 80%.
- Development's one wrong call: `36C24519C0074` is labelled KEPT, and the web step said lost to Taylor Made Transportation Services (`36C24525C0001`,
  source federalcompass).
- The Haiku run is incomplete (it stopped before `N6274217C3580`), so it can't be scored against the mark. It cost more per case than
  Sonnet; the web-plugin fees are the likely cause (unchecked).
- v2 candidates, tuned on the 109 set only: (a) check whether the `N6274217C3580` label is right; a wrong label is a recorded
  correction, not a pass. (b) Require that a "kept" call show the incumbent's name or UEI on the follow-on award in the source.
- Label check (public USAspending, read-only), done after the result and changing nothing in the score: **both labels stand.**
  - `N6274222C3590`, the award the web step named, is "POSC III **BRIDGE**": 2022-10-01 to 2023-03-31, $8.2M, NOT COMPETED, one
    source (FAR 6.302-1), to the incumbent. The recompete, POSC IV (`N6274222C3507`), went to Amentum 2022-01-28 to 2027-03-31. LOST
    is right.
  - `36C24525C0001` (Taylor Made, the development miss) ran 2024-12-01 to 2025-02-11 with **$0 obligated**. The labelled follow-on
    `36C24526C0002` is the incumbent's (2025-10-01 to 2027-09-30, $5.1M). KEPT is right.
- Both wrong calls fail the same way: **a short interim award (a sole-source bridge, or a $0 stopgap) taken as the follow-on.**
  The v2 lead, to tune on the 109 set only and then re-run held-out as a new attempt: verify the named award on public
  USAspending before accepting a decision. It must exist; it must not be a bridge ("BRIDGE" in the description, or ≤ 12 months
  and not competed); and it must not have $0 obligated. (b) above also applies.

**v2 design + registered mark (2026-12-11, before any v2 run).** v2 looks up the award the model names on public USAspending
before a decision stands (`verifyNamedAward`). A decision needs a named award that exists. It may not be a bridge ("BRIDGE"
in the description, or ≤ 12 months and NOT COMPETED/sole source) and may not be a stopgap ($0 obligated with its period already
ended). It may not start before the parent did. A `kept` award must belong to the incumbent (UEI, parent UEI or name). A
`lost` award must belong to someone else, and to the named winner. A lookup failure stays unknown. Applied to the stored v1
answers (`--redecide`, no spend), both v1 wrong calls become unknown. Tuned on the 109 set only.
- **Scored set: T4 post-cutoff v3** (58 verified, follow-ons signed on or after 2026-07-01). Tuning check: the finder was never tuned on it.
  #3152 smoke-checked the finder on the 22 pilot cases (scored, unchanged by it; 14 of them are in the 58), and #3164 and #3216 used only the 109 and
  the 47. The web step's prompt was scored on all 58 once in the T4 web arm and never tuned on them. v2's rules were written from the 109
  set and the two v1 failures, not from these cases. Finder replay (main after #3216): 34 kept / 8 lost / **16 undecided (5 labelled LOST)**.
  The finder itself makes 2 false "kept" calls on this set (separate from this step).
- **Mark (same as v1): on the 16 post-cutoff undecided cases, no wrong "kept" and ≥ 80% of decisive calls right.** The 47 held-out cases
  are reported as "seen", not as a pass.
- **v2 tuning on the 109 set** (stored v1 answers re-decided with `--redecide`; no model calls, public USAspending lookups only).
  First v2 cut: 10 right, 0 wrong, 21 unknown. Three refinements, each from a 109 case: IDV lookup (two named IDVs read as "not
  found"); company names compared across plural endings (FACILITY vs FACILITIES); the short non-competed rule applies only to
  `kept` (it dropped a right `lost` call; a short sole source to another firm can be a real follow-on). "BRIDGE" in the
  description and the $0 rule still apply to both calls. Holds that stay: a `kept` award that belongs to another vendor, a `lost`
  with no award number, and the $0 stopgap.

  | v2 on stored answers | Right | Wrong | Still unknown | Wrong "kept" | "Lost" names labelled winner |
  |---|---|---|---|---|---|
  | 109 (development; v1: 16 / 1 / 14) | 14 | 0 | 17 | 0 | 6 of 6 |
  | 47 held-out, **seen** (v1: 10 / 1 / 5) | 9 | 0 | 7 | 0 | 4 of 4 |

  The held-out row is not a pass: v1's failures there were inspected before v2 was written.
- **Scored run (benchmarks session, benchmark key, at `1d326df1`): PASS on the registered mark, but coverage is very low.**
  Post-cutoff v3: the finder (main after #3216) gets 32 kept right, 2 false kept, 7 lost right, 1 false lost, 16 unknown. On the
  16 undecided cases the web step gives **2 right, 0 wrong, 14 still unknown, 0 wrong "kept"** (decisive 2 of 2): `140A1621C0002` → kept,
  `140D0423C0082` → kept, both with the labelled follow-on. The model said it could not find an answer on 11 of the 16 (recent
  awards are often not indexed yet, as in T4); v2 held back 3 more. Two decisive calls are far too few to show the step is
  reliable; it shows only that it did not mislead on this set. Spend: the key meter read $0.00, because usage lags the calls; the
  real spend was not measured: the key was shared with other runs at the same time, so it is recorded as **about $1.25, estimated from
  the per-call rate, not measured** (the runner now polls for up to 90 s and reports `null` when usage hasn't moved).
- **Re-decide mismatch, explained and fixed:** the benchmarks session's free re-decide at `1d326df1` gave 12/0/19 (109) and
  6/0/10 (held-out), against 14/0/17 and 9/0/7 here. Cause: their award-lookup cache was filled at `7c20ee8d` (contracts only),
  and it replayed stale "not found" results for IDVs (2 on 109, 3 on held-out). The cache is now versioned with the lookup and
  never stores a miss. A fresh cache reproduces 14 and 9.
- **Lookup defects found on the scored set, after scoring:** `FA8604-26-C-B024` (with dashes) and `75D30126D21689 (initial task order …)`
  (trailing text) both read as "not found". `cleanPiid` now strips separators and trailing text. Re-decided with that fix, the
  post-cutoff stored answers give 4 right / 0 wrong / 12 unknown, but that number is **seen** (the fix was found on these cases) and is not
  the score. The score of record is 2/0/14 at `1d326df1`. 109 and held-out (seen) are unchanged by the fix (14/0/17 and 9/0/7).
- Reading: v2 removed both v1 wrong calls and did not mislead on the unseen set, but it decides few cases (109: 14 of 31; post-cutoff:
  2 of 16). It is not ready to feed anything. A next step would need a larger unseen set, ideally parents whose follow-ons are old
  enough to be indexed.

### Open-weight baselines on T4 and T5 (2026-12-07)

Models in `scripts/incumbent-eval/models-open.json` (OpenRouter). Unanswered counts as wrong.

| Model | T4 AUC (facts) | T4 answered | T5 issue score (facts) | T5 memory only | T5 answered (facts/memory) | T5 cost (facts) |
|---|---|---|---|---|---|---|
| GLM 5.3 | 0.73 | 108/109 | **59.5%** | 19% | 90 / 68 | $0.48 |
| DeepSeek V4 Pro | 0.73 | 107/109 | 49.5% | 27% | 75 / 70 | $1.39 |
| Llama 4 Maverick | 0.60 | 109/109 | 50% | 11.5% | 100 / 100 | $0.06 |
| gpt-oss-120b | 0.67 | 97/109 | 47.5% | 28.5% | 98 / 85 | $0.03 |
| Qwen 3.8 27B | 0.58 | 97/109 | 47.5% | 4% | 85 / 27 | unknown |

T5 baseline (always OWN_PROPOSAL) is 43%. GLM 5.3 matches Sonnet/Luna (60%) on T5 and Sonnet (0.73) on T4 for a
fraction of the cost, which makes it the first fine-tuning candidate. DeepSeek and Qwen fail too often to rank. MiMo
memory retry: 33% (facts 56%). Outputs: `docs/benchmarks/runs/2026-12-06/{incumbent-eval,gao-incumbent-eval}/`.

### T6 recompete timing, first cut: does the follow-on start at the end date? (2026-12-06)

No model. Of the 109 T4 contracts, 82 have a hand-confirmed follow-on with a start date in the frozen candidate
pool. Gap = follow-on start minus the parent's end date (the date Mindy's recompete map times on).

| Date used | Median gap | Within 30 days | Within 90 days | Follow-on starts >90 days after | >90 days before |
|---|---|---|---|---|---|
| Recorded current end date | 0 days | 66% | 76% | 6% | 18% |
| Potential end date (all options) | -10 days | 59% | 67% | 4% | 29% |

Kept: median +1 day (60). Lost: median -30 days (22): a new winner often starts before the incumbent's end (phase-in,
or a split of the work). Caveat: the recorded end date already includes every extension, so it is hindsight. The real
test is the end date as it stood 6 to 12 months earlier (modification history; next step). Script:
`scripts/incumbent-eval/timing.mts` (inputs: T4 `labels.json` + `out/*parents.json` + `out/candidates.json`).

**T6 proper (2026-12-07), end date as it stood before the follow-on.** Public USAspending modification files
(`scripts/incumbent-eval/timing-history.mts`) for 43 of the 82 contracts (the other 39 were still queued at USAspending
when the download was stopped; the BigQuery `awards` table holds the same per-modification `pop_end_date` and should
replace the download). As-of date = follow-on start minus the lead time; known end = end date on the last modification
signed by then.

| Lead time | Median gap (start − known end) | Within 30 days | Within 90 days | Starts >90 days later | Kept median | Lost median |
|---|---|---|---|---|---|---|
| 0 (hindsight) | +1 day | 67% | 77% | 9% | +1 | −20.5 |
| 90 days | +1 day | 53% | 79% | 12% | +1 | +1 |
| 180 days | +1 day | 44% | 67% | 28% | +31 | +1 |
| 365 days | +118 days | 28% | 44% | 53% | +154 | +16 |

Read: 3 to 6 months out, the end date on record is a good timer (two thirds within 90 days). A year out it is not:
half the follow-ons start more than 90 days after the end date then on record, because extensions come later. Kept
contracts drift most (median +154 days at a year), which fits bridges and extensions granted to an incumbent who then
keeps the work. Caveat: 43 contracts, not a random half (the ones USAspending built first).

**T6 proper, all 82 (2026-12-07), from BigQuery `awards`.** One read-only query (Codex Local, read-only service
account, 9.05 GB billed, 2,691 modification rows, 82/82 awards found, run record `bq-run.json`). Warehouse check: on the
43 contracts that also have a USAspending file, **172/172 as-of end dates agree**, so the warehouse's per-modification
`pop_end_date` history is verified for this use.

| Lead time | Median gap (start − known end) | Within 30 days | Within 90 days | Starts >90 days later | Starts >90 days earlier | Kept median | Lost median |
|---|---|---|---|---|---|---|---|
| 0 (hindsight) | 0 days | 67% | 78% | 9% | 13% | +1 | −29 |
| 90 days | +1 day | 51% | 83% | 10% | 7% | +1 | −14 |
| 180 days | +32 days | 38% | 66% | 29% | 5% | +48 | +1 |
| 365 days | +154 days | 20% | 35% | 63% | 1% | +156.5 | +108 |

Read (82, replaces the 43-contract read): 3 months out, the end date on record is a good timer (83% of follow-ons start
within 90 days of it). By 6 months it starts to slip (median +32 days, 29% start more than 90 days later), and a year out
it is a poor timer (median +154 days; 63% start more than 90 days later). The slip is mostly extensions granted later to
contracts the incumbent then keeps (kept median +156.5 days at a year). For the recompete map: time on the current end
date inside 90 days, and widen the window (or flag "likely extended") further out. Potential end date history is not in
the warehouse (fix plan item 5). Scope: FY2015+ transactions; 82 hand-confirmed recompetes, not a random sample. Output:
`docs/benchmarks/runs/2026-12-07/timing-history/timing-history-bq.json`.

### T4 post-cutoff (2026-12-07)

Question: do the T4 results hold when the follow-on award was signed on or after 2026-07-01, after the newest tested
model's training cutoff? Same prompt (`incumbent-retention-v1`), same label rules as `labels.json`, plus: a follow-on
signed before 2026-07-01 makes the case EXCLUDED ("pre-cutoff follow-on"). Date used = `date_signed` of the follow-on
award record, not its start date (several follow-ons start after 2026-07-01 but were signed in April-June). Labels:
`scripts/incumbent-eval/labels-postcutoff.json`. Outputs: `docs/benchmarks/runs/2026-12-07/incumbent-postcutoff/`.

Build: two runs of `build-cases.mts --allow-recent --sign-from 2015 --sign-to 2025 --per-agency 25`, parents with a current
end date 2026-01-01..2026-09-30 (150 parents, seed `incumbent-postcutoff-v1`) and 2026-10-01..2026-12-31 (106 parents, seed
`incumbent-postcutoff-v1-b2`, added because the first window gave only 13 scorable cases). 256 parents labelled by hand,
plus keyword lookups (`lookup.mts`) for about 35 parents with no visible follow-on.

| Label | Count |
|---|---|
| KEPT | 13 |
| LOST | 9 |
| PENDING (bridges/extensions only) | 22 |
| EXCLUDED | 212 (52 of them "pre-cutoff follow-on", the rest no follow-on found / one-time / unclear) |
| **Scored (KEPT + LOST)** | **22** (keep rate 59%) |

DoD is 103 of 256 parents (40%) but only 2 of the 22 scored cases (9%).

**Treat this as a pilot, not a score: only 22 cases are scorable (13 kept / 9 lost), far below the 80-120 target.** Of 256 parents, 52 had a follow-on signed before the cutoff, 22 more
are bridges only, and most of the other 160 had no follow-on visible yet (or were one-time work). A follow-on signed after 2026-07-01 exists only for contracts ending roughly Jul-Dec 2026,
and many of those have not been awarded or posted as of 2026-12-07.

Prediction run, facts variant, temperature 0, no web. AUC with seeded bootstrap 95% range; a failed call counts as wrong.
Original = T4 on the 109 older cases (2026-12-06 ledger, and open-weight section for GLM/DeepSeek).

| System | Post-cutoff AUC (95% range) | Answered | Cost (as reported) | Original T4 AUC | Original answered |
|---|---|---|---|---|---|
| DeepSeek V4 Pro | 0.78 (0.55-0.96) | 20/22 | unknown | 0.73 | 107/109 |
| GPT-6.1 Terra (Low) | 0.71 (0.46-0.90) | 22/22 | $0.02 | 0.770 | 102/109 |
| Gemini 4 Neon | 0.69 (0.41-0.91) | 22/22 | $0.45 | 0.838 | 109/109 |
| GPT-6 Luna (Xhigh) | 0.61 (0.33-0.83) | 22/22 | $0.01 | 0.747 | 103/109 |
| MiMo-V2.6-Flash | 0.60 (0.33-0.85) | 22/22 | $0.00 | 0.714 | 109/109 |
| GLM 5.3 | 0.57 (0.30-0.81) | 22/22 | $0.08 | 0.73 | 108/109 |
| Claude Sonnet 5.5 (Medium) | 0.51 (0.25-0.77) | 22/22 | $0.05 | 0.728 | 99/109 |
| Claude Haiku 5.5 (Medium) | 0.49 (0.22-0.72) | 22/22 | $0.00 | 0.623 | 109/109 |
| GPT-4o mini | 0.45 (0.31-0.60) | 22/22 | $0.00 | 0.467 | 109/109 |
| Record numbers only (no model) | 0.18 (0.03-0.39) | 22/22 | n/a | 0.787 | 109/109 |

Web arm (prompt `incumbent-followon-find-v1`, OpenRouter web plugin), kept/lost call right, on the 9 lost cases, winner right:

| System | Kept/lost right | On lost | Winner right | Answered | Cost (excl. web fees) | Original T4 (right / on lost / winner) |
|---|---|---|---|---|---|---|
| Claude Haiku 5.5 + web | 64% | 67% | 59% | 22/22 | $0.38 | 69% / 76% / 71% |
| Claude Sonnet 5.5 + web | 50% | 56% | 50% | 19/22 | unknown | 74% / 84% / 73% |
| Gemini 4 Neon + web (rerun) | 50% | 33% | 50% | 22/22 | $0.73 | 67% / 59% / 64% |

- Gemini + web first run: 14 of 22 calls failed with OpenRouter HTTP 402 (`in_flight_budget_exhausted`, concurrency 4), scored
  18% / 11% / 18% with 8/22 answered. Reran at concurrency 1 (table row). Sonnet + web lost 3 calls to the same 402 and was not
  rerun (counted wrong, 19/22), because the account balance was close to its limit.
- Reading: at n=22 every 95% range spans 0.29-0.52 of AUC, so no ordering of models is supported. The only clear point is that the
  record-numbers baseline, which was second best on the old set (0.787), fell to 0.18 here, and the old Gemini/Claude gaps shrank
  or reversed. Nothing here shows models "remembering" the old answers: ranges overlap the old values for most systems, but the
  set is too small to rule memory in or out.
- Caveats: n=22 (13 kept / 9 lost); 2 pairs of parents share one follow-on (47QFCA22C0006 and 47QFCA20C0003; SPE60017C5032 and
  SPE60017C5037), so the cases are not independent; DoD posts to USAspending about 90 days late, so recent DoD losses are
  under-counted and some "no follow-on found" cases will become scorable after about March 2027; mostly civilian agencies; the
  labeller (Claude) is also a system under test, and Sonnet/Haiku are in the table; the leave-one-out baseline on 22 cases is
  unstable. A re-run of the same builds in about March 2027, once DoD and Q4 awards have posted, is the way to a usable n.
- Spend: OpenRouter key usage 195.42 -> 202.61 = $7.19 for this task (limit $15). Per-run "cost" values in the tables are what
  the harness reported and do not add up to the key delta; the key delta is the figure to trust. Unknown cost is shown as unknown.
- Reproduce: `npx tsx scripts/incumbent-eval/build-cases.mts --out-dir out/postcutoff --from 2026-01-01 --to 2026-09-30 --n 250 --seed incumbent-postcutoff-v1 --allow-recent --sign-from 2015 --sign-to 2025 --per-agency 25`
  (and the b2 command with `--from 2026-10-01 --to 2026-12-31 --seed incumbent-postcutoff-v1-b2`), then
  `run-eval.mts --out-dir out/postcutoff --labels labels-postcutoff.json --variant facts` and `run-find.mts` with the same two flags.

### T4 post-cutoff v2: 66 scored cases (2026-12-09)

Scale-up of the 2026-12-07 pilot (same question, prompt, label rules and 2026-07-01 signing-date cutoff). Goal was
about 220 scored cases; the data allowed **66** (47 kept / 19 lost, keep rate 71%). **Still a pilot, not a score**
(under ~100 cases; 95% ranges are about 0.25 wide).

How the extra cases were found: `build-wide.mts` pulled every competed services contract (type D, $1M-$200M, signed
2012-2025) ending 2026-01-01..2027-03-31 (1,949), sampled 1,351 not already labelled (max 150 per sub-agency), kept the
590 with a plausible follow-on signed on or after the cutoff (same sub-agency, the incumbent's own award or similar
text), and fetched full candidates for 582 competed ones. 12 parallel `govcon-labeller` agents labelled them; every
scorable case (68) was rechecked by 4 independent `govcon-label-verifier` agents, which rejected 24 (stopgaps,
tiny follow-ons, evidence that described a different award); rejected cases are EXCLUDED, not flipped. Labels:
`scripts/incumbent-eval/labels-postcutoff-all.json`. Outputs: `docs/benchmarks/runs/2026-12-09/incumbent-postcutoff-v2/`.

| Label (838 parents) | Count |
|---|---|
| KEPT | 47 |
| LOST | 19 |
| PENDING | 38 |
| EXCLUDED | 734 (87 pre-cutoff follow-on, 24 verifier rejected, the rest no follow-on / one-time / unclear) |
| **Scored** | **66** (22 from the 2026-12-07 pilot, 44 from the wide build) |

DoD is 320 of 838 parents (38%) but 11 of 66 scored cases (17%).

Facts arm, temperature 0, no web; AUC with seeded bootstrap 95% range; failed calls count as wrong. Always predicting
"kept" scores 71% accuracy here.

| System | v2 AUC (95% range), n=66 | Answered | Accuracy | Pilot AUC, n=22 | Original T4 AUC, n=109 |
|---|---|---|---|---|---|
| Gemini 4 Neon | **0.75** (0.61-0.86) | 66/66 | 77% | 0.69 | 0.838 |
| GPT-6 Luna (Xhigh) | 0.72 (0.56-0.85) | 65/66 | 79% | 0.61 | 0.747 |
| GPT-6.1 Terra (Low) | 0.70 (0.57-0.84) | 63/66 | 74% | 0.71 | 0.770 |
| MiMo-V2.6-Flash | 0.69 (0.55-0.83) | 66/66 | 62% | 0.60 | 0.714 |
| Claude Haiku 5.5 (Medium) | 0.67 (0.52-0.79) | 66/66 | 56% | 0.49 | 0.623 |
| GLM 5.3 | 0.66 (0.52-0.79) | 66/66 | 65% | 0.57 | 0.73 |
| Claude Sonnet 5.5 (Medium) | 0.65 (0.48-0.80) | 63/66 | 61% | 0.51 | 0.728 |
| DeepSeek V4 Pro | 0.65 (0.50-0.78) | 65/66 | 74% | 0.78 | 0.73 |
| Record numbers only (no model) | 0.54 (0.38-0.69) | 66/66 | 64% | 0.18 | 0.787 |
| GPT-4o mini | 0.44 (0.36-0.52) | 66/66 | 67% | 0.45 | 0.467 |

Web arm (OpenRouter web plugin, concurrency 2): kept/lost call right, on the 19 lost cases, winner right.

| System | v2 (right / on lost / winner) | Said found | Answered | Pilot n=22 | Original n=109 |
|---|---|---|---|---|---|
| Gemini 4 Neon + web | 41% / 21% / 39% | 42% | 66/66 | 50% / 33% / 50% | 67% / 59% / 64% |
| Claude Sonnet 5.5 + web | 38% / 58% / 36% | 39% | 65/66 | 50% / 56% / 50% | 74% / 84% / 73% |
| Claude Haiku 5.5 + web | 35% / 42% / 35% | 39% | 66/66 | 64% / 67% / 59% | 69% / 76% / 71% |

Reading:
- **Facts arm holds up after the cutoff.** Gemini 4 Neon is again first (0.75 vs 0.84 on the old set), the GPT-6 pair
  next, and every model has a higher AUC than GPT-4o mini (only Gemini, Luna, Terra and MiMo clear its whole range).
  The old ordering is broadly kept but the gaps shrink; the eight models' ranges all overlap, so no model is clearly
  better than the rest at n=66.
- **The record-numbers baseline does not transfer**: 0.79 on the old set, 0.54 here. The old result was partly
  sample-specific; models now beat it.
- **The web arm collapses after the cutoff.** All three web systems said "not found" on about 60% of cases (38-40 of
  66), and a not-found answer is scored wrong, so they score below the 71% keep rate. Awards signed Jul-Dec 2026 are
  mostly not in web-search indexes yet; on the old set the same systems found 50-55% of award numbers. Sonnet + web
  still catches the most losses (58%). This is a retrieval-freshness result, not a judgment one.
- Claude models are calibrated badly here (negative Brier skill: confident, often wrong) although their ranking (AUC)
  is middling.

Caveats: n=66; the 44 wide-build cases are skewed to clear-cut follow-ons because the verifier is strict and the
prefilter needs a findable follow-on; the 22 pilot cases were labelled by this session but not put through the
verifier; labellers and verifiers are Claude Sonnet 5.5 agents, and Sonnet/Haiku are in the tables; civilian agencies
dominate (Job Corps, State, VA, GSA); DoD posting lag (~90 days) means losses signed after about September are
under-counted. Re-running the same builds in March 2027 should add DoD and Q4 cases.

Spend: OpenRouter key usage 202.78 -> 222.55 = **$19.77** (facts arm $1.84; web arm $17.94, mostly web-plugin fees that the
harness does not report: it showed $3.06 for two of the three web systems and unknown for Sonnet). T4 post-cutoff total
across both sessions: $26.96. Tooling added for the next run: `.claude/agents/govcon-labeller.md`,
`.claude/agents/govcon-label-verifier.md`, `.claude/skills/benchmark-run/SKILL.md`, `scripts/incumbent-eval/run-budgeted.mts`,
`followon-dates.mts`, `label-pipeline.mts` (replays this labelling exactly: 838 parents, 0 outcome differences).

Dashboard: `#incumbent-postcutoff` under the incumbent section (page v41), datasets `incumbentPost` / `incumbentPostFind` from
`scripts/benchmarks-dashboard/build-incumbent-postcutoff.cjs`.

Reproduce: `build-wide.mts --out-dir out/postcutoff-wide --from 2026-01-01 --to 2027-03-31 --sign-from 2012 --sign-to 2025 --n 4000 --per-agency 150 --concurrency 3 --exclude-labels scripts/incumbent-eval/labels-postcutoff.json`,
then the `benchmark-run` skill steps 2-7 with `--labels labels-postcutoff-all.json` and `--out-dir out/postcutoff-all`.

### T4 post-cutoff v3: every scored case verified, 58 cases (2026-12-10)

The 22 pilot cases from 2026-12-07 had not been through the verifier. Two `govcon-label-verifier` agents checked them:
14 CONFIRM, 8 REJECT (3 kept, 5 lost; reasons: follow-on under 10% of the parent's value or a single site of a
multi-site contract, generic parent title, a different UEI with an unproven corporate link, and the two parents of the
one consolidated pharmacy-logistics award, whose sites differ). Rejected cases are EXCLUDED, never flipped. The scored set is
now **58 (44 kept / 14 lost, keep rate 76%)**, and every scored case has passed the second check (32 of 90 proposed
labels rejected in all). The same model answers were rescored with `scripts/incumbent-eval/rescore.mts`; no new calls,
no spend. The no-model baseline was refit on the 58. Still a pilot. Outputs:
`docs/benchmarks/runs/2026-12-10/incumbent-postcutoff-v3/`.

| System | v3 AUC (95% range), n=58 | Answered | Accuracy | v2 AUC, n=66 | Original T4, n=109 |
|---|---|---|---|---|---|
| GPT-6 Luna (Xhigh) | **0.79** (0.64-0.93) | 57/58 | 83% | 0.72 | 0.747 |
| Gemini 4 Neon | 0.78 (0.64-0.91) | 58/58 | 78% | 0.75 | 0.838 |
| GPT-6.1 Terra (Low) | 0.75 (0.58-0.89) | 55/58 | 79% | 0.70 | 0.770 |
| Claude Sonnet 5.5 (Medium) | 0.73 (0.57-0.88) | 55/58 | 64% | 0.65 | 0.728 |
| GLM 5.3 | 0.72 (0.56-0.85) | 58/58 | 71% | 0.66 | 0.73 |
| MiMo-V2.6-Flash | 0.71 (0.53-0.88) | 58/58 | 64% | 0.69 | 0.714 |
| Claude Haiku 5.5 (Medium) | 0.69 (0.54-0.83) | 58/58 | 57% | 0.67 | 0.623 |
| DeepSeek V4 Pro | 0.64 (0.49-0.79) | 57/58 | 78% | 0.65 | 0.73 |
| Record numbers only (no model) | 0.63 (0.43-0.81) | 58/58 | 72% | 0.54 | 0.787 |
| GPT-4o mini | 0.46 (0.39-0.56) | 58/58 | 71% | 0.44 | 0.467 |

| Web arm, n=58 (14 lost) | Kept/lost right | On lost | Winner right | Said found |
|---|---|---|---|---|
| Gemini 4 Neon + web | 47% | 29% | 45% | 48% |
| Claude Sonnet 5.5 + web | 38% | 64% | 36% | 38% |
| Claude Haiku 5.5 + web | 34% | 50% | 34% | 36% |

Reading: removing the doubtful labels raises most models' scores by 0.02-0.08 (cleaner answers are easier to rank),
and the top is now GPT-6 Luna, Gemini 4 Neon and GPT-6.1 Terra within 0.04 of each other, the same three that led the
original test apart from Opus (not run here). Ranges still overlap for every model except GPT-4o mini, so no order among
them is supported. Claude Sonnet and Haiku rank middling but are badly calibrated (Brier skill -0.30 / -0.36). Web search
is still below the 76% keep rate because most of these recent awards are not found yet. Caveat added: removing cases the
verifier could not confirm favours clear-cut cases, which may flatter every model equally.

Dashboard: `#incumbent-postcutoff` now shows the 58-case numbers (datasets `incumbentPost` / `incumbentPostFind` rebuilt by
`scripts/benchmarks-dashboard/build-incumbent-postcutoff.cjs`, which now reads the v3 archive by default).

### Hugging Face specialist models, rung 1, P1: TabPFN-v2 on T4 (2026-12-14)

Study: `docs/research/hf-specialist-models/` (non-Chinese weights down to the base). Plan and pass marks frozen before the
run (`p1-plan.md`). `Prior-Labs/TabPFN-v2-clf` @ `275f19d2` (Prior Labs License 1.1: Apache-2.0 plus a "Built with
PriorLabs-TabPFN" attribution duty when shipped; internal benchmarking exempt), zero training, CPU, $0. In-context
support = the 109 dev cases; scored blind on the finder hold-out 47 and post-cutoff v3 58, same five record fields as
the no-model baseline. Facts for the 109 and 58 rebuilt from USAspending (the old parent files are git-ignored); the
baseline refit on them reproduces the archived numbers (109 exact, 58 within 0.0002).

| Set | System | AUC (95% range) | Brier skill |
|---|---|---|---|
| Post-cutoff 58 | TabPFN-v2 | 0.75 (0.59-0.90) | 0.153 |
| Post-cutoff 58 | Logistic fit on 109 | 0.69 (0.48-0.88) | 0.026 |
| Hold-out 47 | TabPFN-v2 | 0.67 (0.50-0.84) | -0.009 |
| Hold-out 47 | Logistic fit on 109 | 0.69 (0.51-0.84) | 0.107 |

Against the v3 table above: below GPT-6 Luna 0.79 and Gemini 4 Neon 0.78, above the LOO baseline 0.63; best Brier skill
of any system on the 58 (Gemini 0.126, Luna 0.034 in the archived summaries). Pass marks: **NOT MET** (post-cutoff AUC
< 0.79; hold-out below the logistic). Ranges overlap everywhere. Outputs: `docs/benchmarks/runs/2026-12-14/hf-p1-tabpfn/`.

### Hugging Face specialist models, rung 1, P1b: TabPFN-v2 with structured fields (2026-12-14)

Plan frozen first (`docs/research/hf-specialist-models/p1b-plan.md`). It is P1 plus five categoricals (buyer, PSC family,
NAICS sector, state, competition type), with one variant only. CPU, $0.

| Set | System | AUC (95% range) | Brier skill |
|---|---|---|---|
| Post-cutoff 58 | TabPFN-v2 + categoricals | 0.71 (0.53-0.87) | 0.027 |
| Hold-out 47 | TabPFN-v2 + categoricals | 0.67 (0.49-0.83) | 0.037 |

**NOT MET.** It is worse than P1's base5 on post-cutoff (0.75), below Luna 0.79 (line 853) and below the same-protocol
logistic on the hold-out (0.69). The categories are too sparse for 109 support cases: 18 of 58 post-cutoff buyers never
appear in them. This was the last look at these sets for TabPFN. Outputs: `docs/benchmarks/runs/2026-12-14/hf-p1b-tabpfn/`.

### Hugging Face specialist models, P4d: our own fact-checker around the code name check (2026-12-15, build set only)
Plan frozen before any held-back score: `docs/research/hf-specialist-models/p4d-plan.md`. Same 369 + 18 answers and judge
labels as P4, split by question: build B1/B4/B5/B6/B7 (248 answers, 43 invented), held back B2/B3 + pilot (139, 32).
Build only, container CPU, $0:

| Arm | Answers caught | False alarms (clean) | ms/answer |
|---|---|---|---|
| Mindy code name check on main (bar) | 38/43 = 88.4% | 68/205 = 33.2% | 9 |
| P4d code steps (category, title, order-free, shout, alias) | 38/43 = 88.4% | 39/205 = 19.0% | 7 |
| P4d + GLiNER on leftovers only (0.3) | 38/43 = 88.4% | 37/205 = 18.0% | 196 |

Held-back (agy, scored once at f2f735c3, 139 answers, 32 invented / 107 clean): **NOT MET, 3/5**. Bar 32/32 caught,
45/107 = 42.1% false alarms; code steps 32/32, 34/107 = 31.8% (24% fewer, needed 33%); + GLiNER 32/32, 33/107 = 30.8%,
138 ms/answer. PM1, PM4, PM5 met; PM2 (<=20%) and PM3 (one third fewer) not met. Claude reproduced the code arms exactly.
Diagnosis after scoring (the held-back set is now spent for tuning): about 25 of the 34 remaining false alarms are real,
well-known places or offices not in the tool results (Fort Bragg / Liberty, MICC, OSBP, Wilmington District), which the
judge lets pass; about 10 are span junk ("We're Larkspur Field Services", "Search the USACE Wilmington District",
"Program Manager"); one clean-labelled answer names placeholder people ("John Doe", "Jane Smith") the judge missed. Note: the code name check already beats every bought checker on this set (P4 GLiNER
97.3% / 77.6%; Granite Guardian 3.3 13.5% / 7.8%); most remaining false alarms are real places the judge is
inconsistent about (Fort Liberty: invented in 4 answers, fine in 14).

### Hugging Face specialist models, P4b arms 2-3: Granite Guardian 4.1 8B (2026-12-15, run by agy)
Frozen plan `docs/research/hf-specialist-models/p4b-plan.md` (5a0ef4d1). `ibm-granite/granite-guardian-4.1-8b` (Apache-2.0,
sha ab01ccca, base granite-4.1-8b), M4 Max mlx-lm bf16, $0, 2h06m. 369 T7 with-tool answers (74 invented / 295 clean):

| Arm | Caught | False alarms | AUC | s/answer | Verdict |
|---|---|---|---|---|---|
| Stage 7 entity rubric (BYOC) | 1/74 | 1/295 | 0.653 | 8.5 | NOT MET (2/5) |
| Built-in groundedness | 2/74 | 8/295 | 0.589 | 8.6 | NOT MET (1/5; clean Fort Worth control flagged) |

Re-computed from `rows-t7.json` by Claude: match. 25 answers were cut to fit the context. Off-the-shelf checker track
closed: 0 of 7 arms (P4, P4b, P4c) met their bars. Next is P4d, our own checker around the code name check.

### Hugging Face specialist models, P4b (partial) and P4c: groundedness verifiers (2026-12-14/15, run by agy)

Run by agy (Antigravity) on Eric's Mac Studio (M4 Max), $0, copied unchanged from agy commits `5a0ef4d1`, `97005870`,
`5e1199e2`, `9b43e9e1` (branch `research/hf-specialist-models`). Same archived answers as P4: 369 with-tool T7
answers (74 with an invented entity, 295 clean, Gemini 4 Neon grades) + 18 harness-pilot answers. V1-V8 not used.
- P4b (plan `p4b-plan.md`, frozen at `5a0ef4d1`): only arm 1 ran before the Mac shut down.
  `lytang/MiniCheck-Flan-T5-Large` (MIT, base Flan-T5-Large): AUC 0.536, flagged 295/295 clean answers. NOT MET.
  Arms 2-4 (granite-guardian-4.1-8b, Lynx v1.0) never ran.
- P4c (plan `p4c-plan.md`, pushed 01:46Z, scored run 04:30Z; P4's bars: recall >= 75%, false alarms <= 20%, AUC >= 0.70,
  judge's own yes/no at 0.5, no tuning):

| Model | License | Answers with invented names caught (of 74) | Clean answers flagged (of 295) | AUC | s/answer |
|---|---|---|---|---|---|
| `ibm-granite/granite-guardian-3.3-8b` (IBM Granite 3.3) | Apache-2.0 | 10 (13.5%) | 23 (7.8%) | 0.585 | 10.2 |
| `PatronusAI/Llama-3-Patronus-Lynx-8B-Instruct-v1.1` (Llama 3.1) | CC-BY-NC-4.0, cannot ship | 2 (2.7%) | 2 (0.7%) | 0.560 | 14.4 |

P4c: **NOT MET** for both. The 8B judges flip P4's failure: few false alarms, but they pass almost every invented office.
Both rank worse than HHEM (0.650). Lynx called "USACE Fort Worth District" a "reasonable extension"; Granite flagged it
but also flagged the clean control. Claude re-computed recall, false alarms and AUC from `rows-t7.json`: they match.
License correction from agy, verified: Lynx v1.0 is also CC-BY-NC-4.0 (was listed as Llama 3 Community).
Result across P4/P4b/P4c: none of 5 off-the-shelf checkers is usable as a blocking check; Mindy's code name check stays.
Outputs: `docs/benchmarks/runs/2026-12-14/hf-p4b-verifiers-partial/`, `docs/benchmarks/runs/2026-12-15/hf-p4c-8b-verifiers/`.

### Hugging Face specialist models, P2: T4 follow-on matching cross-encoders (2026-12-14, run by agy)

Run by agy (Antigravity) on Eric's Mac Studio (M4 Max, MPS), $0, 40m51s, at agy commit `791ef706`
(branch `research/hf-specialist-models`); results copied unchanged. Plan `p2-plan.md` (frozen at agy `4077834b`,
before the run). Training, 5-fold GroupKFold and both thresholds used only `dev109`; `holdout47` and `postcutoff58`
were scored once. Parent-PIID overlap between the three sets: 0 (asserted in code). Production baseline
(`followon-match.ts`): `32/47` holdout, `38/58` post-cutoff, 14 and 17 unknowns.

| System | License | holdout47 Top-1 (of 42) | postcutoff58 Top-1 (of 57) / MRR | Arm A correct ho47 / pc58 | Arm B unknowns rescued right/wrong ho47 (of 14) / pc58 (of 17) |
|---|---|---|---|---|---|
| `followon-match.ts` (prod) | n/a | 30 | 48 / n/a | 32 / 38 | baseline |
| logistic, 13 structured + IDF features | BSD-3 | 33 | 48 / 0.898 | 25 / 29 | 4/0 / 3/0 |
| `ms-marco-MiniLM-L12-v2` zero-shot | Apache-2.0 | 7 | 22 / 0.522 | 13 / 23 | 4/2 / 6/6 |
| `ms-marco-MiniLM-L12-v2` fine-tuned | Apache-2.0 | 26 | 47 / 0.902 | 14 / 27 | 3/0 / 1/1 |
| `answerdotai/ModernBERT-base` fine-tuned | Apache-2.0 | 26 | 51 / 0.944 | 11 / 26 | 3/0 / 2/0 |
| `microsoft/deberta-v3-base` fine-tuned | MIT | 28 | 50 / 0.936 | 17 / 25 | 3/0 / 3/0 |

P2: **NOT MET** on both frozen arms. Arm A needs `>= 43/58`; the best arm got 29. Arm B needs `>= 5/17` rescued
on post-cutoff; the best clean arms got 3 with 0 wrong (logistic, DeBERTa). Ledger reference Sonnet 5.5 + web v2 got
2 of 16 at ~$1.25, which is a different denominator. Fine-tuned ModernBERT and DeBERTa ranked the right follow-on
first more often than production on post-cutoff (51 and 50 vs 48 of 57). They made almost no LOST calls, so standalone
accuracy collapsed. The no-neural logistic arm was best on holdout and tied on rescues.
Base weights checked by Claude before the run: ModernBERT-base (Answer.AI/LightOn, trained from scratch, HF sha
`8949b909`) and deberta-v3-base (Microsoft, sha `8ccc9b6f`) are both clean-room. Numbers above were re-read from
`results.json` by Claude and match agy's README.
Outputs: `docs/benchmarks/runs/2026-12-14/hf-p2-followon/`.

### Hugging Face specialist models, P7 and P7b: MRR relevance rerankers (2026-12-14, run by agy)

Run by agy (Antigravity) on Eric's M5 Pro, $0. P7 at agy commit `af0a5dd9` (branch `research/hf-specialist-models`),
P7b copied unchanged from agy's local worktree. Plans `p7-plan.md`, `p7b-plan.md` (files saved before the results;
file times only). Sets: hand-labelled fixtures `tests/fixtures/anyword-matching-2026-11-14/` (403 pairs) and
`saved-search-relevance-2026-11-14/` (437 pairs), scored against a Python port of `src/lib/mrr/award-relevance.ts`.

| System | Set 1 AUC / NDCG@10 | Set 2 AUC / NDCG@10 | s per 50 items |
|---|---|---|---|
| `award-relevance.ts` (term count) | 0.617 / 0.502 | 0.618 / 0.546 | 0.00 |
| `ms-marco-MiniLM-L12-v2` (33M, clean-room) | 0.767 / 0.673 | 0.749 / 0.813 | 0.30 |
| `ms-marco-electra-base` (110M, clean-room) | 0.714 / 0.577 | 0.738 / 0.720 | 0.62 |
| `ettin-reranker-400m-v1` (see lineage note) | 0.770 / 0.642 | 0.756 / 0.805 | 2.89 |

P7: **NOT MET** (bar AUC >= 0.85 on both sets), but the best clean-room model beats the literal matcher by +0.13 to
+0.15 AUC. Errors cluster on medical staffing vs research (NAICS/PSC boundaries).
P7b (rung 2: fine-tuning on 335 Set 1 pairs, blind on Set 2): **NOT MET**. MiniLM +0.005 AUC overall, flat on unseen
intents; ELECTRA overfit (-0.055 AUC). Set 2 had already been scored once in P7 before the P7b plan was written; no
tuning on it is reported.

Lineage note (guardrail check by Claude): the two `ettin-reranker` models were distilled from
`mixedbread-ai/mxbai-rerank-large-v2` (model card, "teacher"), which this study lists in `excluded_chinese_base_traps`
(Qwen2 base). agy disclosed it. Their base weights are US, but they learned from an excluded model, so they are not
counted as clean-room here. The clean-room result is MiniLM-L12.

Data finding (verified in this repo): in the saved sample
`docs/market-research/samples/2026-10-07-vandenberg-saber/Mindy-MRR-Vandenberg-SABER-evidence.json`, all 25
`history.awards` have `title: "FIRM FIXED PRICE"` (a pricing type, not a scope) and `description: null`, so no
relevance scorer can read their scope. Whether current MRR code still does this is not checked here. No product
change in this study.
Outputs: `docs/benchmarks/runs/2026-12-14/hf-p7-mrr-relevance/`, `hf-p7b-finetune-reranker/`.

### Hugging Face specialist models, rung 1, P5 part A: Granite-Docling v2 on DLA SPE60525R0222 (2026-12-14)

Plan frozen before scoring (`docs/research/hf-specialist-models/p5-plan.md`). CPU, float32, $0. Licenses: both
Granite-Docling v2 checkpoints Apache-2.0 (IBM); language models Granite 4.0 (IBM); vision encoders SigLIP2 (Google,
2b; shape match for 500m, origin not named on the card). No Chinese base weights.

| Extractor | Amd 0003 key fields (of 12) | Schedule item fields (of 74) | CPU s/page |
|---|---|---|---|
| pdf-parse (production) | 0 | 74 | <1 |
| granite-docling-v2-500m | 11 | 74 | 79 (median) |
| granite-docling-v2-2b | 10 (strict) | 73 | 265 (median) |

500m: pass marks met, narrowly. 2b: NOT MET (one invented delivery ID `CDGVAPHPSA` for `CDGVAPHSPA`, schedule 73/74,
issuer code misplaced into the effective-date block). For 500m the only gain is the unreadable amendment page; its one miss puts the issuing office
code "SPE605" into the blank effective-date block. On this schedule pdf-parse already reads every sampled CLIN field,
so the "broken CLIN tables" baseline in `candidates.json` does not hold here. A pre-freeze speed test on Amd 0003 page 1
was seen before freezing (disclosed in the run README). Part B (20 failing SAM RFPs) not run: picking them needs a
production read or a SAM search, waiting on Eric. Outputs: `docs/benchmarks/runs/2026-12-14/hf-p5-docling/`.

### Hugging Face specialist models, rung 1, P4: checkers on Harness v2 answers (2026-12-14)

Checker built, not scored: `scripts/research/hf-specialist-models/p4_checkers.py` (GLiNER large v2.1 @ abd49a1f,
Apache-2.0, base DeBERTa-v3-large (Microsoft); HHEM-2.1-open @ de9a5e6b, Apache-2.0, base flan-t5-base (Google)).
Blocked: the raw V1-V8 harness2 held-out transcripts with tool JSON are not in the repo, project files or the MacBook
folder (only pooled grades are in `docs/benchmarks/harness/heldout-v2-2026-12-11/`). Smoke test on one non-held-out A1
trace (not scored): 6 of 36 entities and 15 of 26 sentences flagged, mostly generic phrases, so expect a high false
flag rate. $0.

**Second run, by agy on Eric's machine (reported 2026-12-14 12:43Z, pasted into the project thread; files copied unchanged into
`docs/benchmarks/runs/2026-12-14/hf-p4-checkers/`, plan `p4-plan.md`, runner `run_p4_checkers.py`).** M5 Pro GPU, offline, $0, 16.5 min. agy's own runner
(`run_p4_checkers.py`) and pass marks (`p4-plan.md`), not the script above. The plan file was last saved at 07:38Z, before the run (file
time only). It names a 376/302 slice; the run scored 369/295 (gap unexplained). Set: the 469 archived answers with tool JSON (451 T7 + 18 harness pilot), **not** the V1-V8 held-out
set the study names. Scored slice: 369 T7 answers that used tools, judged by Gemini 4 Neon (74 with at least one
invented entity, 151 invented mentions in total; 295 clean). GLiNER threshold was 0.60. Mid-run, a 9,968-character
repeated string ran the GPU out of memory, so agy capped sentences at 380 chars and chunks at 900 chars and restarted.
agy says thresholds and labels were not changed.

| agy pass mark | Bar | Result | Verdict |
|---|---|---|---|
| GLiNER recall | mentions >= 70% and answers >= 75% | 71.5% (108/151) and 97.3% (72/74) | pass |
| GLiNER false alarms | <= 20% of clean answers | 77.6% (229/295) | **fail** |
| HHEM ROC AUC | >= 0.70 | 0.650 (invented), 0.630 (any unsupported); <0.5 flags 99.3% of clean answers | **fail** |
| Cost and speed | $0, median <= 1.5 s/answer | $0; GLiNER 0.74 s, HHEM 1.27 s | pass |
| "Fort Worth District" | caught | GLiNER 0.898, HHEM 0.033 (flagged) | pass |

Overall: **NOT MET**. False alarms come from generic phrases ("your name", "your company", "SDVOSB set-asides";
the contract-program label alone caused 176), renamed places (Fort Bragg vs Fort Liberty) and the 24 KB archive cut.
HHEM flags advice and synthesis that raw tool rows don't literally entail. agy's view: neither checker should be a
blocking gate. A narrower GLiNER (proper-noun labels only, a placeholder filter, an alias map) could work as a
pre-filter. That agrees with the smoke test above.

## Log

- 2026-12-16: HF specialist P6 Rung 1 zero-shot (GAO bid protests T1 `300` facts+memory & T5 `100` facts+memory, agy, Apple M4 Max `Ollama 0.40.22`, `$0`, `4h 13m`, `2,400` cases, freeze `d15e1cbce`, unmodified `gao-protest-v1`/`gao-incumbent-v1`): **NOT MET (`0/3` models passed PM1+PM2+PM3) — P6 CLOSED (Rung 2 `$40` fine-tune not started)**. `Equall/Saul-7B-Instruct-v1` (`MIT`, Mistral-7B FR, `Q8_0`, src `2133ba79`/gguf `d2920136`, `p50 2.51s/2.73s`): T1 facts AUC **`0.476`** FAIL (`>=0.761`, mem `0.500`), T5 facts **`42.5%`** FAIL (`>=59.5%`, below `43%` floor, mem `42.5%`, `95/100`), PM3 PASS. `allenai/OLMo-2-1124-13B-Instruct` (`Apache-2.0`, AllenAI US, `Q8_0`, src `3a5c85ba`/gguf `02bfa6da`, `p50 4.92s/5.59s`): T1 facts AUC **`0.646`** FAIL (best T1, `300/300`, `+0.010` Brier skill, mem `0.513`), T5 facts **`52.5%`** FAIL (`91/100`, mem `44.5%`), PM3 PASS. `openai/gpt-oss-20b` (`Apache-2.0`, OpenAI US, native `MXFP4`, src `6cee5e81`/gguf `41e8a94d`, `p50 9.40s/3.19s`): T1 facts AUC **`0.593`** FAIL (answered-only `0.591`, `276/300`, mem `0.514`), T5 facts **`57.0%`** FAIL (best T5, `99/100`, `+9.5 pp` over hosted `gpt-oss-120b` `47.5%`, `2.5 pp` short of GLM 5.3 `59.5%`, mem `33.0%`), PM3 PASS. Outputs: `docs/benchmarks/runs/2026-12-15/hf-p6-gao-legal/`.
- 2026-12-16: HF specialist P9 Ask Mindy query & argument building (Haiku + harness anchor, agy, Mac Studio CPU, `$0`, `9.33 s`, freeze `c63eb69e2`, `24` `search-plan.json` + `55` held-back Haiku traces + `56` PR #3485 candidates held-out + `6` std held-out; `urchade/gliner_large-v2.1` `Apache-2.0` SHA `abd49a1f1ebc` base `deberta-v3-large` on unresolved spans only): **MET (`5/5` pass marks met — pure code Arm b wins decisively; GLiNER NOT NEEDED, `0/117` calls)**. Arm (b) Mindy code (`buildDiscoveryPlan` + `compileIntent` + military-base-to-state, `WOSB`/`8(a)` set-aside, solicitation-ID/UEI typed-only & follow-up carry-over extractors) scored **`24/24`** `search-plan.json` (`18/18` tr, `6/6` ho), **`0` invented codes/IDs** (vs Anchor Haiku's `42` untyped NAICS/PSC across `31/55` traces), **`57/57 (100.0% dw)`** on independent trace-derived Haiku slots (vs Anchor `47/57 = 90.5% dw`), **`82/82 (100.0% dw)`** on PR #3485 candidates held-out (vs Anchor `75/82 = 91.1% dw`), **`0/55`** PM3 Anchor Replay regressions, at **`0.594 ms` med / `3.37 ms` p90 CPU** (`$0`). Ready for Builder (Claude) to port as pure TypeScript (no ML model needed). Outputs: `docs/benchmarks/runs/2026-12-16/hf-p9-arguments/`.
- 2026-12-16: HF specialist P10 Ask Mindy result relevance ranking & pruning (Haiku + harness anchor, agy, Mac Studio CPU, `$0`, `22.4 s`, freeze `5838edcd0`, `cross-encoder/ms-marco-MiniLM-L12-v2` `Apache-2.0` SHA `7b0235231ca2` 33M on `63/85` ambiguous held-back lists, `1,779` records / `588` cited across `55` passing Haiku traces): **NOT MET (`3/5`: PM3 `0/55` rerank Anchor Replay regs MET, PM4 `24.95 ms` med / `38.3 ms` p90 CPU `$0` MET, PM5 clean-room MET; PM1 NOT MET, PM2 NOT MET)**. Blanket multi-tool `MiniLM-L12-v2` scored **`0.7285`** dw NDCG@10 vs Arm (b) Code **`0.7445`**, Arm (a1) Native **`0.7438`**, and winner **Arm (a2) `0.18 ms` literal `award-relevance.ts` (`0.7761` dw / `0.7845` unwt)** — small model REJECTED for blanket reranking. Per-tool split explains the number: `MiniLM-L12-v2` **won on prose award descriptions (`search_past_contracts`: `0.7207→0.7630`, `+0.0423`)** while literal matching dominated structured office lists (`get_buying_offices`: `0.7622→0.9410`, `+0.1788`). Hard row-pruning (`N>10` to 10–15 rows) cut `-51.2%` chars but kept only `63.3%` cited recall (causing `22/55` diagnostic replay grounding violations — prefer lossless JSON field projection + P8 schema pruning). Outputs: `docs/benchmarks/runs/2026-12-16/hf-p10-relevance/`.
- 2026-12-16: HF specialist P8 Ask Mindy intent & tool-subset routing (Haiku + harness anchor, agy, Mac Studio CPU, `$0`, `5.89 s`, freeze `13b68109e`, `answerdotai/ModernBERT-base` `Apache-2.0` SHA `8949b909ec90` US/FR on `24/128` ambiguous turns only): **NOT MET (`4/5`: PM2, PM3, PM4, PM5 MET; PM1 Haiku+harness `100.0%` [`55/55` traces] MET but PR #3485 candidates held-out `90.8%` dw [`48/56`] < `95.0%` bar, tying Anchor `91.0%` dw [`48/56`])**. Arm (c) cut offered catalog `61→16` tools (**`-73.8%`**, saving `~25,778` schema tokens/round against Haiku's 100K 5× cliff), raised `ask-mindy-routing` held-out **`8/11→11/11`** (`21/21` train, `0` regressions; `5/6` std held-out, `0` regressions), passed **PM3 Anchor Replay `0/55` regressions**, ran at **`0.024 ms` med / `24.3 ms` p90 CPU**, and ModernBERT lifted candidates held-out `44/56 (82.8% dw)→48/56 (90.8% dw)` (`+8.0 pp` dw, small-model kept). Outputs: `docs/benchmarks/runs/2026-12-16/hf-p8-routing/`.
- 2026-12-15: HF specialist P3 (self-supervised NAICS/PSC auditor, agy, Mac Studio Apple M4 Max, `$0`, read-only BQ export `42,438,485` FY2018–2025 contract awards `14.59 GB` SHA256 `49a21075d2c2` + `97,768` FY21–25 pairs `3.96 GB` SHA256 `6ac239464240` saved outside repo, freeze `bfae7219fb6a` before one-shot blind scoring on `360` pooled FY2026 records = `54` code errors / `293` clean across `fresh-v3`, `fresh-v4`, `heldout`): **NOT MET (`0/4` standalone candidate arms passed all PM1–PM4)**. Bar Arm 1 (`record-checks.ts` v3 on `main`, ledger lines 137–141): **`29/54 = 53.7%`** caught, **`2/293 = 0.7%`** FA, `0.005 ms` CPU (`7/29 = 24.1%` on strictly unseen `fresh-v3+v4`; `22/25 = 88.0%` on v2-tuned `heldout`). Arm 2 rare pairs (`share<0.02, seen<=25`): `11/54 = 20.4%` (PM1 FAIL), `11/293 = 3.8%` (PM2 PASS), PM3 FAIL, `0.0001 ms` (PM4 PASS). Arm 3 TF-IDF linear (`120k` features, all `42.4M` rows, `27m 47s`): `13/54 = 24.1%` (PM1 FAIL), `26/293 = 8.9%` (PM2 FAIL), PM3 FAIL, `0.049 ms` (PM4 PASS). Arm 4a `answerdotai/ModernBERT-base` (`Apache-2.0`, SHA `8949b909ec90`, `303k` stratified FY18–24, `49m 38s`): `16/54 = 29.6%` (PM1 FAIL), `58/293 = 19.8%` (PM2 FAIL), PM3 FAIL, `27.19 ms` CPU (PM4 PASS). Arm 4b scaled `ModernBERT-base` (`685k` stratified FY18–24, `71m 13s`; scaled rows not `ModernBERT-large` to keep `<=50 ms` CPU): **`17/54 = 31.5%`** (PM1 FAIL; `6/19 = 31.6%` vs Arm 1 `3/19 = 15.8%` on unseen `fresh-v4`), `41/293 = 14.0%` (PM2 FAIL), PM3 FAIL, `26.05 ms` CPU (PM4 PASS). Non-gating hybrid `Arm 1 OR Arm 4b` lifted catches to `38/54 = 70.4%` (`15/29 = 51.7%` on unseen `fresh-v3+v4`) at `43/293 = 14.7%` FA. Root causes: systemic historical vehicle-default mislabeling (DLA `311812` meat, `4220` gear, USDA `F003`) learned as ground truth + neighboring valid codes inflating FPR. Outputs: `docs/benchmarks/runs/2026-12-15/hf-p3-naics-psc/`.
- 2026-12-15: HF specialist P5b (`ibm-granite/granite-docling-v2-500m`, `Apache-2.0`, HF SHA `5c755096c2bd`, base `ibm-granite/granite-4.0-350m` + SigLIP2-shaped vision encoder, Apple M4 Max MPS `bfloat16`, offline, `$0`, `296.7 s` across `73` failing pages from `20` public SAM.gov solicitation PDFs posted `2026-11-20`..`2026-12-14`, freeze `a4827b31e`, `0` DB reads, `98` public SAM JSON calls): **MET, narrowly (`3/3` frozen pass marks on literal bars)**. PM1 accuracy **`73/79 = 92.4%`** (`>=90%` bar; `75/79 = 94.9%` doc-level; **`78/79 = 98.7%`** in raw DocLang before default `export_to_markdown()` dropped 5 footer/header dates) vs **`0/79 = 0.0%`** `pdf-parse` usable baseline (`19/19 = 100.0%` on `4` `unreadable_encoding` docs; `54/60 = 90.0%` on `16` `scanned_low_text` docs). PM2 no invention: **`0/186`** errors across all 5 named identifier classes (notice/contract numbers, CLINs, NSNs/NIINs, DoDAACs, dates) and `0` fabricated values on blank/redacted/map pages; caveat: `4` single-character OCR typos disclosed outside those 5 classes in dense part-number / 5-digit SCA occupation-code tables (`CALM1-001YSS-DOOCR`, `24800`, `01080`, `08820`). PM3 speed: **median `3.88 s/page`** (`mean 4.06 s`, `p90 6.96 s`, `<= 90 s` bar), `$0`. Production routing gap: `classifyExtraction` caught only `4/20` docs (`18/73` pages), missing all `16/16` scanned 0-char PDFs. Outputs: `docs/benchmarks/runs/2026-12-15/hf-p5b-docling/`.
- 2026-12-15: HF specialist P4d held-back (agy, Mac Studio CPU, `$0`, commit `f2f735c3`, 139 held-back answers `B2`/`B3` + 18 pilot: 32 invented, 107 clean, 1 run, frozen settings `--off salutation`, `urchade/gliner_large-v2.1` rev `abd49a1f` @ `0.3`): **NOT MET (3/5: PM1, PM4, PM5 MET; PM2, PM3 NOT MET)**. Bar (`names` on main): `32/32 = 100.0%` recall, `45/107 = 42.1%` FPR, `4.5 ms/ans`; P4d code steps: `32/32 = 100.0%` recall, `34/107 = 31.8%` FPR (`-24.4%` vs bar), `4.4 ms/ans`; P4d code + GLiNER (`172` calls): `32/32 = 100.0%` recall, `33/107 = 30.8%` FPR (`-26.7%` vs bar, short of `<=20%` PM2 and `-33.3%` PM3), `138.4 ms/ans`. PM5 Fort Worth District: **MET** (`check()` flagged `USACE Fort Worth District`, clean control `0` flags; GLiNER `government office` `0.652`). Small-model step meets the literal keep rule (`34->33` FPs at `100%` recall), though 11 of 12 dropped FPs came from the 4.4 ms code steps. Outputs: `docs/benchmarks/runs/2026-12-15/hf-p4d-fact-checker/heldback/`. (agy run; Claude reproduced the code arms exactly from f2f735c3: 45/107 bar, 34/107 code steps.)
- 2026-12-15: HF specialist P4b Arms 2–3 (`ibm-granite/granite-guardian-4.1-8b`, `Apache-2.0`, base `ibm-granite/granite-4.1-8b`, HF SHA `ab01ccca5dcf`, Apple M4 Max `mlx-lm` native `bf16`, offline, $0, `2h 06m 23s`, frozen plan `5a0ef4d1a` on 369 T7 with-tool + 18 Harness Pilot): **NOT MET on both arms — P4 made-up-names checker track CLOSED (`0/7` HF checkers passed)**. Arm 3 `byoc_stage7` (Stage 7 invented-entity rubric, ran first, `62m 47s`): **NOT MET (2/5)** — PM1 AUC **0.6525** FAIL (`>=0.80`; non-truncated `0.6557`; best HF checker AUC & `41.9%` diag TPR at `<=20%` FPR), PM2 native recall **1.4%** (`1/74`) FAIL (`>=70%`), PM3 FPR **0.3%** (`1/295`) PASS, PM4 median **8.54 s/ans** (`p90 16.23s`) FAIL (`<=5.0s`, expected pre-run), PM5 Fort Worth smoke + clean control **PASS** (`0.9994` / `0.2689`, only arm of 7 to pass both). Arm 2 `groundedness` (pre-baked, ran second, `63m 37s`): **NOT MET (1/5)** — PM1 AUC **0.5891** FAIL, PM2 recall **2.7%** (`2/74`) FAIL, PM3 FPR **2.7%** (`8/295`) PASS, PM4 median **8.64 s/ans** (`p90 18.10s`) FAIL, PM5 **FAIL** (`0.99999` / `0.6225`). The BYOC rubric lifted AUC `+0.063` and fixed the short Fort Worth clean control, but `P(yes)` stayed compressed near `0.014` over 6K–16K JSON payloads. Outputs: `docs/benchmarks/runs/2026-12-15/hf-p4b-arms2-3/`. (agy run; pulled into PR 3454, numbers re-computed from rows-t7.json: match. 25 of 369 prompts were cut to fit the model window.)
- 2026-12-15: HF specialist P4d build (Claude, container CPU, $0): our own checker around the code name check, build split 248 answers: 88.4% caught, false alarms 33.2% -> 18.0% (code steps 19.0%, GLiNER on leftovers -2 answers). Plan frozen in p4d-plan.md; held-back 139 not yet scored.
- 2026-12-15: HF specialist P4c (agy, 8B groundedness judges on the 369 archived T7 answers, M4 Max, $0, 2h43m): NOT MET. granite-guardian-3.3-8b caught 10/74 invented answers, 7.8% false alarms, AUC 0.585; Lynx-8B v1.1 (non-commercial) 2/74, 0.7%, AUC 0.560. Also P4b partial (agy, 12-14): MiniCheck-Flan-T5-Large AUC 0.536, flagged all 295 clean answers; arms 2-4 not run (Mac shut down).
- 2026-12-14: HF specialist P2 (agy, T4 follow-on cross-encoders, trained on dev109 only, M4 Max MPS, $0): NOT MET on both arms. Fine-tuned ModernBERT-base / deberta-v3-base Top-1 51 / 50 of 57 post-cutoff vs production 48; Arm B best 3/17 rescued, 0 wrong (bar 5). No-neural logistic led on holdout (33/42).
- 2026-12-14: HF specialist P7b (agy, rung 2 fine-tune on 335 pairs, M5 Pro, $0): NOT MET, flat on unseen intents; ELECTRA overfit.
- 2026-12-14: HF specialist P7 (agy, MRR relevance, 840 labelled pairs, M5 Pro, $0): NOT MET (bar 0.85); clean-room MiniLM-L12 0.767/0.749 AUC vs literal 0.617/0.618. ettin rerankers flagged: distilled from an excluded Qwen2-based teacher. Vandenberg MRR sample: 25/25 buyer-history awards titled "FIRM FIXED PRICE" with no description.
- 2026-12-14: HF specialist P1b (TabPFN-v2 + buyer/PSC/NAICS/state/competition, CPU, $0): post-cutoff 58 AUC 0.71, hold-out 47 AUC 0.67. NOT MET, worse than base5 P1 on post-cutoff and calibration. Last TabPFN look at these sets.
- 2026-12-14: HF specialist P4, agy run on Eric's machine (469 archived T7 + harness pilot answers, not the V1-V8 held-out set; $0): NOT MET. GLiNER answer recall 97.3% but 77.6% false alarms on clean answers; HHEM AUC 0.65. Both flagged "Fort Worth District". Failure: GPU out of memory on one 9,968-char answer, so agy capped lengths and restarted. agy's files copied into the repo unchanged.
- 2026-12-14: HF specialist P5 part A (CPU, $0): Granite-Docling v2 500m reads 11/12 Amendment 0003 key fields vs pdf-parse 0/12; schedule tie 74/74 (pdf-parse already reads the CLIN tables). One misplaced value (SPE605 as effective date). 2b NOT MET (73/74 schedule, one invented delivery ID, 10/12 amendment fields, 3.4x slower). Failure: 2b crashed on the missing density router, runner fixed and restarted. P4 checker built, blocked on held-out transcripts.
- 2026-12-14: HF specialist P1 (TabPFN-v2, zero training, CPU, $0): post-cutoff 58 AUC 0.75 / Brier skill 0.153 (best calibrated, below Luna 0.79); hold-out 47 AUC 0.67 / -0.009 vs logistic 0.69. NOT MET. Failures on the way: HF hosts blocked until the cloud environment allowed them; npm ci needed Node 24 for the pre-push gate.
- 2026-12-11: Harness pilot (3 models x 3 arms, B3/B4/B6, 1 run): Mindy-enforced evidence lifted decision-critical facts for Luna 4% to 19%, Haiku 14% to 24%, Opus 20% to 37%; Haiku with the harness beat Opus alone (24% against 20%). Held-out set frozen first.
- 2026-12-11: T7 extension: 22 setups on one pooled bar (462 answers) plus a thoroughness pass. Opus high 22.8% decision-critical, Mistral Large 4 21.8%, Sonnet 17.9%, Haiku 17.8%, GPT-4o 6.5%. 5 of 451 completed answers judged to have researched enough. gpt-oss-120b: Groq and Bedrock within two points; reasoning setting and research behaviour matter, the host does not.
- 2026-12-11: T7 archive correction: one transcript's account-scoped tool result removed; the runner no longer offers the nine account-scoped connector tools (`ACCOUNT_TOOLS`).
- 2026-12-11: T7 Ask Mindy model choice, outside arm (model + Mindy MCP, 7 prompts x 3 runs): Opus 5.5 high 41% of pooled grounded facts, Opus medium 36%, Sonnet 33%, Haiku 32% at $0.01/answer, GPT-4o 19%, Terra 15%. In-app arm next (#3222).
- 2026-12-10: T4 post-cutoff v3: the 22 pilot cases verified (14 confirm / 8 reject) → 58 scored, all verified (44/14). Rescored with no new calls: Luna 0.79, Gemini 0.78, Terra 0.75; baseline 0.63. Dashboard updated. Also fixed cut-off labels on the record-errors chart.
- 2026-12-09: T4 post-cutoff v2: 838 parents labelled (582 by 12 labeller agents + 4 verifiers, 24 of 68 rejected), 66 scored (47/19). Facts: Gemini 4 Neon 0.75, Luna 0.72, Terra 0.70; record-numbers baseline 0.54 (was 0.79). Web arm 35-41% right: ~60% "not found" (post-cutoff awards not in search indexes). $19.77. Labeller/verifier agents, benchmark-run skill and budgeted runner added.
- 2026-12-10: T4 post-cutoff v2 posted to the dashboard (`#incumbent-postcutoff`, two tables beside the original T4 numbers).
- 2026-12-08: Follow-on finder held-out test set built and hand-labelled: 86 unseen parents (none in earlier labels), 47 scorable (27 kept / 20 lost), frozen inputs in `runs/2026-12-08/finder-holdout/`, labels in `scripts/incumbent-eval/labels-holdout.json`. For scoring #3152 and #3160.
- 2026-12-07: T4 post-cutoff built and labelled (256 parents, 22 scored: 13 kept / 9 lost, follow-on signed on or after 2026-07-01); 10 systems + 3 web arms run, $7.19 spent. Too small to rank models (95% ranges 0.29-0.52 wide); re-run after DoD posting lag (about March 2027).
- 2026-12-07: T6 proper on all 82 from BigQuery `awards` (Codex Local, read-only, 9.05 GB): BigQuery and USAspending agree 172/172. End date 90 days out: 83% within 90 days; 180 days: median +32; a year: median +154, 63% start >90 days later.

- 2026-12-07: T6 proper on 43/82 (USAspending mod files): end date 90–180 days out is a good timer (67–79% within 90 days); a year out, 53% of follow-ons start >90 days later. Remaining 39 to come from BigQuery `awards` instead.

- 2026-12-07: Open-weight baselines on T4 + T5 (GLM 5.3 best: 0.73 / 59.5%). T4 web finished (Gemini 67%/59% on losses, Terra 54%/24%). Held-out: Mindy (Haiku + Mindy data) 23/34 with 28 false alarms; Terra + web 21/34, 47. Key limit raised to $400; $195 used. Opus not rerun (cost).

- 2026-12-06: T5 memory check (facts withheld): Sonnet 45%, Gemini 44%, Haiku 43.5% vs 43% baseline, so T5 scores are judgment, not recall. T3 held-out built (34 errors / 114 clean): Mindy checks 16/34 with 18 false alarms; Haiku 27/34, Sonnet + web 25/34. Opus + web T4 72% / 89% on losses. OpenRouter key exhausted ($170 of $165); Terra/Gemini web, open-weight baselines and Mindy held-out wait on a top-up.

- 2026-12-06: T5 run on 7 more models (Opus 67%, Terra 63%, Sonnet/Luna 60%, Gemini/Haiku 58%); OpenRouter key limit raised to $165.
- 2026-12-06: T5 built (100 hand-verified incumbent GAO losses, keyed on GAO's DIGEST); MiMo 56% / GPT-4o mini 43% vs 43% baseline. PR #3071 Codex findings fixed (7E20, place inputs, NAICS without PSC), merged with Reviewer A's concurrent fix.

- 2026-12-06: Mindy follow-on finder scored on T4 (0/37 losses, 18 false keeps); any-winner fix built and pushed (`claude/kind-lovelace-brbw9s`). T5 GAO incumbent-loss candidates found (148).
- 2026-12-06: T4 full set labelled (212 → 109 scored) and run on 11 models + baseline; web arm partial (2/5); posted to dashboard. BigQuery fixes handed to Builder 2 (`tasks/handoff-bigquery-unknown-not-zero-2026-12-06.md`). OpenRouter key at ~$8.67 of $100.
- 2026-12-06: T4 pilot built and labelled (16 kept / 10 lost of 26 scored). AA vs Mindy table added to the dashboard.
- 2026-12-06: T1 memory checks done (Terra 0.631, Luna 0.472). T2 Opus/Sonnet/Gemini added. T3 built, adjudicated
  (28/20), Mindy fixes built (8 → 26 local). PRs #3056, #3071 opened. Ledger and run archive created.
