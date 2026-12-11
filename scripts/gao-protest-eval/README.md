# GAO protest outcome test

Answers one question: **given the facts of a bid protest and the protester's arguments, can a model predict
how GAO will rule?** The answer key is GAO's own published ruling, so nothing in it is anyone's opinion.

It is the first outcome-graded task for a federal procurement benchmark: the real world has already graded it.

## What a model sees and what it is scored on

Every GAO decision has the same shape: DIGEST (states the outcome), the opening paragraph (protester, agency,
solicitation, the protester's arguments) ending in a one-line ruling ("We deny the protest."), BACKGROUND (the
procurement facts), DISCUSSION (GAO's reasoning), and a closing ruling above the General Counsel's signature.

- **Answer key:** the opening ruling line, kept only when the closing ruling agrees (3,577 agree, 7 disagree in
  the pinned dataset). Mixed rulings take the strongest disposition: any sustained ground = sustained, GAO's own count.
- **Model input:** the opening paragraph with the ruling removed, plus BACKGROUND, cut before DISCUSSION.
  The DIGEST, the reasoning and both rulings are never shown.
- **Leak filter:** a case is excluded when its input contains "sustain", "dismiss" (any form), or ruling language
  ("we conclude", "the protest is denied"). Agency dismissal requests ("Req. for Dismissal", "Reply to Opposition
  for Dismissal") are filings made after the protest that point at the ruling; a person's spot check found them,
  and they affected 30% of dismissed cases before the rule. The rule is conservative: it also drops cases that
  mention an earlier round. `out/label-audit.md` lists exclusions per outcome, so the effect on each class is visible.
- **Only protests:** requests for reconsideration and for protest costs are a different question and are excluded.

| Score | Meaning |
|---|---|
| **Sustain ranking (AUC)** | Does the model give sustained protests a higher sustain probability than the rest? 0.5 = chance, 1 = perfect. |
| **Brier skill** | Is the sustain probability better than always answering the sample's sustained share? 0 = no better, below 0 = worse. |
| **Outcome accuracy** | sustained / denied / dismissed, against always answering the most common outcome. |
| **Answered** | A missing or malformed answer is never dropped: it counts as wrong, and as p = 0.5. |
| **Cost, p50** | From token counts × the model list's prices. Unknown is "unknown", never $0. |

Every score has a seeded bootstrap 95% interval. Two models whose intervals overlap are not shown apart.

The sample is stratified (100 of each outcome by default) so the rare outcome can be measured: in the
published decisions only about 1 in 12 protests is sustained. Scores are read against the sample's own base rate.

## The memory check

The decisions are public and older than every candidate model's training cutoff, so a model may remember a
case instead of judging it. The `name_only` variant shows only the case name, file number and date. A model with
no memory of the decision scores near chance there. A clearly higher score means memory, and its facts score
measures memory too. The clean test is decisions published after a model's cutoff: those come from the GAO
protest collector (the `claude/gao-protest-collector` branch) and are the planned held-out set.

## Steps

**1. Get the dataset.** The public CC BY 4.0 dataset
[KMisener90/GAO-Bid-Protest-Dataset](https://github.com/KMisener90/GAO-Bid-Protest-Dataset). The CSV is a Git LFS
file, so download it through the media host, pinned to a commit:
```bash
curl -sSL -o gao.csv https://media.githubusercontent.com/media/KMisener90/GAO-Bid-Protest-Dataset/fc0791030c6bcc2d4c4368a777ab58df4f198f6d/data/GAO5kSplit_0.5Beta_CSV.csv
```
Its sha256 at that commit is `6a7e01c4ac38ae7c5c07cb775d6eb7710bb7887527e704573fd2b773623f8dda`; `out/cases.json` records it.

**2. Build the cases.** Offline.
```bash
npx tsx scripts/gao-protest-eval/build-cases.mts --file gao.csv --commit fc0791030c6bcc2d4c4368a777ab58df4f198f6d
```
Then read `out/label-audit.md`: 20 random cases with GAO's ruling line and where each input starts and ends.

**3. Run models.** One call per case per variant per model; roughly $2–3 for 300 cases × 8 models × 2 variants
at 2026-12-06 OpenRouter prices.
```bash
npx tsx --env-file=.env.local scripts/gao-protest-eval/run-eval.mts --limit 10   # smoke run
npx tsx --env-file=.env.local scripts/gao-protest-eval/run-eval.mts
```
The model list defaults to `scripts/extraction-eval/models-openrouter.json`. In a Claude Code cloud session, prefix
`NODE_USE_ENV_PROXY=1` (and `OPENROUTER_API_KEY=proxy-injected` where the proxy holds the key).
Read `out/compare-facts.md` and `out/compare-name_only.md`.

## Files

| File | Role |
|---|---|
| `build-cases.mts` | Step 2: writes `out/cases.json` and `out/label-audit.md` (git-ignored, rebuilt from the pinned file) |
| `run-eval.mts` | Step 3: writes `out/runs/<variant>/<model>.json` and `out/compare-<variant>.md` |
| `src/lib/evals/gao-protest/` | Answer key and input (`outcome.ts`), sampling and prompts (`cases.ts`), scoring (`score.ts`), unit-tested |

Attribution: the dataset is by KMisener90, CC BY 4.0; the decisions are GAO's. Cite the repository and commit.
