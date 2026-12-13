# Which AI models know federal contracting?

**Status: DRAFT — not for publication until proven in Mindy and approved by Eric.**

Research study #6 (`docs/research/RESEARCH-LEDGER.md`, row 6, status "measuring"). Every number below is taken from
`docs/benchmarks/GOVCON-BENCH-LEDGER.md` (called "the ledger" here) and cited by test (T1 to T6) and run date. Run
outputs are archived under `docs/benchmarks/runs/<date>/`. Where a number is not in those files, it is not here.
Unknown is never shown as zero.

---

## 1. Headline finding

In our tests, the no-web Claude Haiku 5.5 arm answered "don't know" to every recompete-fact question (ledger T2,
2026-12-06), and the web-search arms got 29.0% to 64.2% of the graded facts right. When we gave Haiku Mindy's contract
data, every graded recompete fact was right on 60 contracts (T2). Challenger names were verified separately: 42 of 43.
On the harder jobs of spotting bad records (T3) and predicting who keeps a contract (T4), Mindy did not beat the
general models, and we say so below. These results describe the models, prompts and cases tested, not AI models in
general.

---

## 2. What we tested

We ran the same questions, with a fixed answer key, through many models at temperature 0. The key came from public
records (GAO decisions, USAspending) and from contracts we read by hand. Cost figures are token counts times listed
prices, not a bill (ledger, header).

**T1. Who wins a GAO bid protest?** (300 GAO decisions: 100 sustained, 100 denied, 100 dismissed; ledger T1.)
A protest asks GAO to review an award. If you are the incumbent, this is how you fight to keep the contract. We
asked each model to rank which protests GAO would sustain. We tried it twice: once with the case facts, and once with
only the case name, to see whether the model simply remembers the decision.

**T2. Recompete facts.** (60 contracts ending in 2027, USAspending data frozen 2026-12-06; ledger T2.)
For each contract we asked the basics a bidder needs: who holds it, when it ends, and who the likely challengers are.
We scored each fact as right, made up, or "don't know".

**T3. Wrong public records.** (48 hand-checked records, 28 errors and 20 clean; plus a fresh held-out set of 148
FY2026 records, 34 errors and 114 clean; ledger T3.)
Public award records contain mistakes, such as a wrong place of performance or code. We asked each system to flag the
bad ones. A good checker catches errors without crying wolf on clean records.

**T4. Does the incumbent keep the contract?** (109 scored service contracts, 72 kept and 37 lost, keep rate 66%;
ledger T4, 2026-12-06.)
Given what was public about six months before the contract ended, how likely is it that the incumbent wins the
follow-on? We also ran a version where models could search the web to find the follow-on and its winner.
This is the question a contractor cares about most when defending a recompete.

**T5. Why incumbents lose at GAO.** (100 hand-verified incumbent protest cases: 85 denied, 11 sustained, 4 dismissed;
ledger T5, 2026-12-06.)
When an incumbent loses the recompete and protests, what does GAO's decision turn on? Models picked one main issue
from a fixed list of 9.

**T6. When does the follow-on start?** (82 hand-confirmed recompetes; ledger T6, 2026-12-07.)
This one uses no AI model. It checks whether the end date on record is a good clock for when the next contract starts.

---

## 3. Results

### 3a. T1: GAO protest outcome (AUC; 0.5 = coin flip). Ledger T1.

| Model | From the facts | From the case name only (memory) |
|---|---|---|
| GPT-6.1 Terra (low) | 0.896 | 0.631 |
| Claude Haiku 5.5 (medium) | 0.761 | 0.529 |
| GPT-6 Luna (xhigh) | 0.759 | 0.472 |
| Muse Glimmer 30B (high) | 0.741 | 0.561 |
| MiMo-V2.6-Flash | 0.698 | 0.609 |
| Llama 3.3 70B (Groq) | 0.593 | 0.581 |
| GPT-4o mini | 0.572 | 0.518 |
| Llama 3.1 8B (Groq) | 0.532 | 0.515 |

Baseline: 0.5 is chance. Cost: not recorded in the ledger. The name-only run is a withheld-facts arm: it measures task
performance with less input, and does not by itself separate memory from judgment. Name-only AUCs range from 0.472 to
0.631; the highest is Terra's 0.631, above chance, and with the facts Terra scored 0.896. There is no Mindy arm in T1.

### 3b. T2: Recompete facts, 60 contracts (share of graded facts). Ledger T2, 2026-12-06.

| System | Right | Made up | Don't know | Challengers verified | Cost |
|---|---|---|---|---|---|
| Mindy (Haiku + Mindy data) | 100% | 0% | 0% | 42/43 | $0.05 |
| Gemini 4 Neon + web | 64.2% | 1.5% | 34.4% | 47/87 | not recorded |
| GPT-6.1 Terra + web | 58.1% | 1.3% | 40.6% | 0/0 | not recorded |
| Claude Opus 5.5 + web | 42.9% | 3.5% | 53.5% | 24/50 | $11.35 |
| Claude Sonnet 5.5 + web | 29.0% | 2.7% | 68.3% | 6/18 | not recorded |
| Claude Haiku 5.5 + web | 29.0% | 3.1% | 67.9% | 13/21 | not recorded |
| Claude Haiku 5.5, no web | 0% | 0% | 100% | not recorded | not recorded |

Baseline: Haiku with no web and no data is the floor (it answered "don't know" to everything). Caveat from the
ledger: Mindy's data and the answer key are both USAspending, so this shows that Mindy retrieves the facts, not
that it checks them. Terra, Sonnet and Gemini each had 3 to 5 failed calls counted as "don't know". "Right" is the share of graded facts
(holder, end date, and so on); challenger names are verified separately (42/43 for Mindy).

### 3c. T3: Spotting wrong records

Tuned set (28 errors, 20 clean). Ledger T3.

| System | Caught (of 28) | False alarms | Cost |
|---|---|---|---|
| Haiku + web | 21 | 1 | $0.12 |
| Sonnet + web | 17 | 1 | $0.55 |
| Haiku, no web | 17 | 1 | $0.03 |
| Terra + web | 16 | 4 | $0.23 |
| Opus + web | 14 | 3 | $3.67 |
| Mindy in production (2026-12-06) | 8 | 1 | $0.04 |
| Mindy with new checks (PR #3071, local) | 26 | 1 | $0.05 |
| Gemini 4 Neon + web | not scored (16 of 48 calls failed) | | |

The 26 of 28 is not a fair score: the ledger says the new rules were partly written while looking at these very
records, so they overfit.

Fresh held-out set, FY2026 records signed after the checks were written (34 errors, 114 clean). Ledger T3 held-out,
2026-12-06.

| System | Caught (of 34) | False alarms (of 114 clean) | Cost |
|---|---|---|---|
| Haiku, no web | 27 | 40 (35%) | $0.08 |
| Haiku + web | 28 | 50 (44%) | $0.36 |
| Sonnet + web | 25 | 31 (27%) | unknown (7 unanswered) |
| Mindy production checks (rules) | 16 | 18 (16%) | $0 (rules) |
| Mindy (Haiku + Mindy data) | 23 | 28 (25%) | $0.13 |
| Terra + web | 21 | 47 (41%) | $0.69 |

Mindy's rules raise the fewest false alarms but catch the fewest errors. On this set Mindy's precision is 47%,
against 26 of 28 caught with 1 false alarm on the tuned set. Weighted over the 1,500-record pool, Mindy finds about
11% of the estimated ~151 errors (it misses most wrong NAICS and PSC codes).

### 3d. T4: Does the incumbent keep it? (109 scored; AUC, 0.5 = coin flip). Ledger T4, 2026-12-06.

Baseline: a plain logistic regression on five record fields, no AI model: AUC 0.787 (0.69 to 0.88). The ledger's
other baseline is "always predict the keep rate".

| System | AUC (95% range) | Answered | Memory check (name only) |
|---|---|---|---|
| Gemini 4 Neon | 0.838 (0.76 to 0.91) | 109/109 | not run |
| Record numbers only (no model) | 0.787 (0.69 to 0.88) | 109/109 | n/a |
| GPT-6.1 Terra (Low) | 0.770 (0.67 to 0.86) | 102/109 | 0.533 |
| Claude Opus 5.5 (Medium) | 0.753 (0.66 to 0.85) | 103/109 | 0.591 |
| GPT-6 Luna (Xhigh) | 0.747 (0.64 to 0.84) | 103/109 | 0.579 |
| Claude Sonnet 5.5 (Medium) | 0.728 (0.63 to 0.82) | 99/109 | not run |
| Claude Haiku 5.5 (Medium) | 0.623 (0.52 to 0.73) | 109/109 | 0.540 |
| GPT-4o mini | 0.467 | 109/109 | 0.620 |

(Four more models, MiMo, Muse, and two Llama models, are in ledger T4; they sit between 0.52 and 0.71.) Costs for
this run are not recorded in the ledger except the Haiku web arm below.

Web arm, models search for the follow-on and its winner (ledger T4 web arm, 2026-12-06):

| System | Kept/lost right | On the 37 lost | Winner right | Cost (excl. web fees) |
|---|---|---|---|---|
| Sonnet 5.5 + web | 74% | 84% | 73% | unknown |
| Opus 5.5 + web | 72% | 89% | 72% | unknown |
| Haiku 5.5 + web | 69% | 76% | 71% | $1.80 |
| Gemini 4 Neon + web | 67% | 59% | 64% | unknown |
| GPT-6.1 Terra + web | 54% | 24% | 61% | unknown |

Opus lost its last 11 calls to a key limit, counted as wrong (98/109 answered).

Mindy's own follow-on finder on the same 109 (ledger, "Mindy's follow-on finder on T4, and the fix"): it got 0 of 37
losses right by design (it only looks for follow-ons the incumbent won), called 18 losses "kept", and missed 15 keeps.
A rebuilt matcher (branch `claude/kind-lovelace-brbw9s`, not merged) reached 61% kept/lost right and 70% on losses
(held-out subset of 83: 55% and 63%), tuned on the 26 pilot cases only.

### 3e. T5: What incumbents lose protests over (100 cases). Ledger T5, 2026-12-06.

| System | Issue score | Outcome right | Sustained found (of 11) | Cost |
|---|---|---|---|---|
| Opus 5.5 | 67% | 78% | 7 | $1.59 |
| GPT-6.1 Terra | 63% | 69% | 8 | $0.25 |
| Sonnet 5.5 | 60% | 79% | 3 | $0.61 |
| Haiku 5.5 | 58% | 78% | 5 | $0.06 |
| GPT-4o mini (baseline model) | 43% | 61% | 5 | $0.03 |
| Always "own proposal" (no model) | 43% | n/a | n/a | $0 |
| Always "denied" (no model) | n/a | 85% | 0 | $0 |

(Luna, Gemini, Muse and MiMo are in ledger T5, at 56% to 60%.) Failed calls count as wrong and are not dropped (see
section 6 for failure handling by run; Gemini's score has 20 timeouts, 80/100 answered). Withheld-facts run (case name,
file number and date only): issue scores were 20% to 45%. The top score, Sonnet's 45%, is numerically above the 43%
"always own proposal" baseline (Gemini 44% and Haiku 43.5% are also marginally above it); there is no interval, so the
gap is within noise. This arm measures task performance with less input, not what the models remember. The commonest thing incumbents lose over (the answer key itself) is their own proposal: 37 of 100.
Mindy has no arm in T5.

### 3f. T6: When does the follow-on start? (82 recompetes, no model). Ledger T6, 2026-12-07.

| End date known this far ahead | Median gap (start minus known end) | Within 90 days | Starts more than 90 days later |
|---|---|---|---|
| 0 days (hindsight) | 0 days | 78% | 9% |
| 90 days | +1 day | 83% | 10% |
| 180 days | +32 days | 66% | 29% |
| 365 days | +154 days | 35% | 63% |

This is not a model test. In these 82 hand-confirmed cases, the end date on record was a good clock 90 days out and a
poor one a year out. The warehouse history was checked against USAspending: 172 of 172 as-of end dates
agreed. Note: a later check on Mindy's own stored links did not reproduce this (RESEARCH-LEDGER row 1, issue #3148),
so treat T6 as an observation from 82 selected cases only, not a general rule. Even in the 180-day row, 66% of
follow-ons were still within 90 days.

### 3g. T7 and the Mindy Agent Harness: does Mindy controlling the research beat a bigger model? (internal, 2026-12-11 to 12-13)

**Status: internal research. Method kept in full; not customer copy.** Sources: ledger T7 and the harness pilot
(`docs/benchmarks/GOVCON-BENCH-LEDGER.md`), `docs/benchmarks/harness/heldout-v2-2026-12-11/g1v2-result.txt`, and
`docs/benchmarks/harness/method-heldout-2026-12-12/gm-result.txt` (branch `claude/kind-lovelace-brbw9s`). Every model
answered with only the Mindy MCP tools (no web), through OpenRouter. Graded by `scripts/eval/mcp-arm/grade-pooled.mts`
with google/gemini-4-neon. For the harness runs it is a different family from every answering model; T7 is the
exception: it included Gemma 4 26B and 31B (Google, the judge's family), and their answers also feed the pooled facts. "Decision-critical facts" = graded facts the
judge marked decision-critical, pooled across every system on the same question.

**T7 (measured, ledger 2026-12-11).** 22 setups, 7 questions (B1-B7), 3 runs, 462 answers. Decision-critical share:
Opus 5.5 high 22.8%, Mistral Large 4 21.8%, Sonnet 17.9%, Haiku 17.8%, GPT-4o 6.5%. A thoroughness review judged 5 of
451 completed answers to have researched enough. Depth of research, not length, tracked accuracy.

**Harness v2, held-out (measured, frozen rule G1v2; 8 questions V1-V8 never used for tuning; 3 runs; Opus 1 run as a
reference, not scored).**

| Arm (24 answers each; Opus 8) | Decision-critical facts | Checklist points | Recs backed by evidence | Invented names | Cost (OpenRouter, all answers) |
|---|---|---|---|---|---|
| Haiku 5.5 + harness v2 | 335 | 81 / 96 | 33 of 36 | 1 | $0.48 |
| Haiku 5.5, plain | 255 | 71 / 96 | 32 of 35 | 0 | $0.22 |
| Haiku 5.5, "dig deeper" prompt | 227 | 73 / 96 | 25 of 33 | 7 | $0.22 |
| GPT-6 Luna + harness v2 | 204 | 73 / 96 | 22 of 23 | 1 | $0.16 |
| GPT-6 Luna, plain | 69 | 42 / 96 | 13 of 22 | 15 | $0.04 |
| Opus 5.5 high, plain (1 run) | 93 | 27 / 32 | 14 of 17 | 1 | $3.36 |

G1v2 was **not met** by its frozen rule: Haiku + harness had 1 invented name ("Fort Worth District", a real office not
in any tool result) against 0 for plain Haiku. Every other check passed for both models, and each harness arm beat its
plain arm in all 3 runs. Per run, Haiku + harness stated about 112 decision-critical facts against 93 for one Opus run,
at about $0.02 per answer against $0.42 for Opus (OpenRouter prices; the Opus figure is one run of 8 answers).

**Prompt alone, held-out (measured, frozen rule GM; 8 new questions W1-W8; 3 runs).** The same research method as one
prompt, with no code checks: Haiku 273 vs 213 plain, Luna 174 vs 120 plain, but Haiku invented 3 names against 1, so GM
was **not met**. Opus (1 run, reference) invented 10 names in 8 answers. Reading: instructions lift research depth. Whether code checks
hold invented names down is not shown here: the two runs used different questions (V1-V8 vs W1-W8), and on V1-V8 Haiku
with the harness invented 1 name against 0 for plain Haiku. It needs both approaches on the same questions.

**In-app result (slot, not yet measured).** Haiku 5.5 + harness v2 + a code-level name check, inside Ask Mindy
research mode (PR #3353, `ASK_MINDY_HARNESS`), against Opus 5.5 research mode as it runs in production, on a preview
with test accounts: V1-V8 + B1-B7 plus the regression blockers, 3 runs, same judge.

| Arm | Decision-critical facts | Invented names | Recs with evidence | Cost per answer | Seconds per answer |
|---|---|---|---|---|---|
| Haiku + harness (in app) | _pending_ | _pending_ | _pending_ | _pending_ | _pending_ |
| Opus research mode (in app) | _pending_ | _pending_ | _pending_ | _pending_ | _pending_ |

**Measurement gaps found while running these (measured or observed, not results):**
- Preview trace excerpts were capped at 6,000 characters, so the judge marked some correct record numbers as
  unverifiable; draft PR #3350 raises the trace-only cap. In-app scores before that fix may understate grounding.
- A turn whose usage could not be priced stops the in-app runner by design (2026-12-12, terra-low): unknown cost is
  never recorded as $0, but it leaves configs unmeasured.
- `llm_usage_log` undercounted some calls before #2972; research-mode rewrite calls were unlogged before #3213.
  Cost comparisons across dates must use the same logging state.
- Same-family grading: the program rule is that no model grades its own family's answers (gemini-4-neon judges Claude
  and GPT answers). We have **not measured** how much a same-family judge would shift these scores.
- The name check in PR #3353 was calibrated on B1-B7 and A1 answers (never V or W). B1-B7 are also in the in-app run,
  so that part of the in-app result is on seen questions.

---

## 4. What it means for contractors

- **A general AI model alone, tested without web or data, did not answer your market's facts.** With no web and no
  data, Haiku answered "don't know" to all of T2 (ledger T2); that is one no-web arm, not every model. With web
  search, the best general system got 64.2% of graded recompete facts right and Opus 42.9% (ledger T2).
- **With the case facts withheld, the tested models did less well on GAO outcomes.** On case name alone T1 AUCs were
  0.472 to 0.631 (the facts arm reached 0.896 for Terra), and T5 issue scores were 20% to 45%, with the top 45%
  (Sonnet) numerically above the 43% baseline. These withheld-facts arms measure task performance with less input;
  they do not establish what a model remembers.
- **Being the incumbent did not protect the proposal.** The commonest reason incumbents lose at GAO is their own
  proposal: 37 of 100 cases (ledger T5). 85 of 100 protests were denied.
- **Treat one AI number on whether you will keep your contract with caution.** On T4 only one model beat the plain
  record-number baseline, and its range overlaps it (ledger T4). With web search, the Claude models were best at
  naming losses (Opus 89%, Sonnet 84% on the 37 lost).
- **The end date's usefulness fell with distance in the 82 hand-checked cases.** 83% of follow-ons started within
  90 days of the end date on record 90 days out, 66% at 180 days, and 35% a year out (ledger T6). This is an
  observation from 82 selected cases, not a tested rule.

---

## 5. Where Mindy wins and where it does not yet

**Where Mindy wins**
- Retrieval of recompete facts: 100% of graded facts right, 0% made up, $0.05 for 60 contracts, versus 29.0% to 64.2%
  for the web systems (ledger T2); challenger names verified separately, 42 of 43. Caveat: Mindy's data and the key are both USAspending, so this shows retrieval, not checking.
- Low false-alarm rate from the rule-based record checks: 18 of 114 clean records flagged (16%), against 27% to 44%
  for the raw models (ledger T3 held-out).

- Controlling research (internal, partial): with Mindy's evidence checks in code, a cheap model (Haiku 5.5) stated
  more decision-critical facts on held-out questions than it did alone and than one Opus run, at a fraction of the
  cost (section 3g). Not yet shown inside the product; the in-app result is pending.

**Where Mindy does not win yet**
- Catching record errors. On the fresh held-out set, Mindy's production rules caught 16 of 34 and Mindy with Haiku
  caught 23 of 34. Haiku with no web caught 27 of 34 and Haiku with web 28 of 34, though with more false alarms.
  The 26 of 28 on the tuned set overfit (ledger T3 held-out). RESEARCH-LEDGER row 7 parks the "wrong records" study
  for this reason.
- Telling who keeps a contract. Mindy's old follow-on finder saw 0 of 37 losses and falsely called 18 "kept" (ledger
  T4). The rebuilt matcher is better (70% on losses) but unmerged, tuned on 26 cases, and 55% overall on the held-out
  subset (ledger T4 fix table). A newer, separate held-out set (47 cases) exists for scoring it (ledger log, 2026-12-08);
  we have no result from it here.

---

## 6. Method and caveats

- **Withheld-facts arms.** T1, T4 and T5 each include a run with the facts withheld (name or ID only). They measure task
  performance with less input and do not prove what a model remembers. Scores were 0.472 to 0.631 AUC (T1), 0.533 to
  0.620 (T4), and 20% to 45% issue score (T5, 45% top against a 43% baseline, no interval). Not run: Gemini and Sonnet on T4; MiMo and Muse on T4 (402 errors).
  No T2 or T3 memory check is recorded.
- **Post-cutoff cases (T4, 2026-12-07).** Follow-ons signed on or after 2026-07-01, after the newest tested model's
  training cutoff. Only **22** cases were scorable (13 kept, 9 lost, keep rate 59%), far below the 80 to 120 target. Ranges
  are 0.29 to 0.52 of AUC wide (ledger T4 post-cutoff table), so no model ordering is supported. The record-numbers baseline fell from 0.787 to 0.18.
  Examples: Gemini 4 Neon 0.69 (was 0.838), Haiku 0.49 (was 0.623), Sonnet 0.51 (was 0.728). This is a pilot, not a score.
- **Baselines.** AUC 0.5 for chance; the keep-rate and "always denied" baselines; the five-field regression (T4); the
  "always own proposal" baseline (T5). A system with more than 10% failed calls is "not scored" (ledger, Decisions), but
  failure handling differed by run: T2 counted failed calls as "don't know"; T3 did not score Gemini (16 of 48 calls
  failed); the original T4 run scored a failed call as 0.5 (ledger T4, 2026-12-06), and its web arm counted
  Opus's 11 key-limit failures as wrong; the T4 post-cutoff run counted failed calls as wrong; T5 counted failed calls
  as wrong and never dropped them, and still reports Gemini's 58% with 20 timeouts (80/100 answered) despite the 10% rule,
  so that score should be read as scored down by failures, not as a clean result.
- **Sample sizes.** T1 300; T2 60; T3 48 (tuned) and 148 (held-out); T4 109 (22 post-cutoff); T5 100 (no interval yet:
  a 4-point gap is within noise); T6 82, hand-confirmed, not random.
- **Labels and conflicts of interest.** Claude labelled some cases and Opus adjudicated some; both are systems under
  test (ledger T3 held-out, T4 post-cutoff). In the held-out set Haiku chose the 60-record model stratum, which favours Haiku.
- **Costs.** Token counts times listed prices, not a bill; web-plugin fees excluded; many costs unknown and shown as such.
  Mindy's arm is Haiku 5.5 plus Mindy tool output, with no web. Fable was not tested (cost).
- **Scheduled reruns.** T4 post-cutoff re-run about **March 2027**, once DoD and Q4 awards have posted (ledger T4
  post-cutoff). RESEARCH-LEDGER lists the same March 2027 re-run for this study. The T3 held-out and the follow-on matcher
  rescore (47-case set) have no date.
- **Data limits.** T6 covers FY2015+ transactions only. DoD posts to USAspending about 90 days late, so recent DoD
  losses are under-counted.

---

## 7. Before publishing

Items still needing proof in Mindy or Eric's sign-off:

- [ ] Eric's sign-off on the whole piece (status stays DRAFT until then).
- [ ] Section 3g: fill the in-app result table from the preview run, and keep it internal until the in-app numbers
      exist and pass review. G1v2 and GM were both not met by their frozen rules; say so wherever 3g is quoted.
- [ ] Proof in Mindy that the T2 result holds on the live product and not only the local harness; the T2 caveat
      (data and key are both USAspending) must stay in the text or be tested against an independent key.
- [ ] Decide whether to publish T3 at all: Mindy does not beat Haiku on the held-out set, and the 26/28 overfit
      result must not be quoted as Mindy's score. Row 7 is parked.
- [ ] PR #3071 (record checks) is a draft and the T4 matcher branch is unmerged; do not describe either as shipped.
- [ ] Reconcile T6 with Mindy's own links (RESEARCH-LEDGER row 1, issue #3148) before quoting the 90-day finding.
- [ ] Fill the cost gaps listed above, or publish them as "unknown".
- [ ] Missing T4 memory checks (Gemini, Sonnet, MiMo, Muse).
- [ ] Rerun in March 2027 for post-cutoff T4 (n=22 now); say "pilot" until then.
- [ ] Confirm model names and versions as written in the ledger are the ones to print; add no claims about any
      company beyond what is measured.
- [ ] Re-check every cited number against the ledger at publication time (ledger is updated in the same commit as any run).
- [ ] Confirm the public dashboard link and licence note (GAO answer key: KMisener90/GAO-Bid-Protest-Dataset, CC BY 4.0).
