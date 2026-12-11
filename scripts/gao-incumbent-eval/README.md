# T5: what do incumbents lose GAO protests over?

The incumbent lost the follow-on award and protested to GAO. Given the filing-time facts and the incumbent's
arguments, can a model say **how GAO ruled and the main issue GAO's decision turned on?** The answer key is GAO's
own DIGEST (its summary of its reasoning), so the grader is GAO.

This ties GAO to recompete defense: it measures whether a system knows where incumbents actually lose, not only
whether a protest wins.

## The cases (`labels.json`, committed)

- Source: the public CC BY 4.0 dataset [KMisener90/GAO-Bid-Protest-Dataset](https://github.com/KMisener90/GAO-Bid-Protest-Dataset)
  at commit `fc0791030c6bcc2d4c4368a777ab58df4f198f6d` (same file and download as `scripts/gao-protest-eval`).
- Candidates: award protests (an award, task order, BPA or selection) where a sentence of the decision calls the
  protester the incumbent and does not mention the awardee or intervenor. 148 found.
- Hand check, every candidate read: **100 kept** (94 full incumbent, 6 incumbent for part of the work), 48 excluded:
  another firm was the incumbent (22), the protester was only a subcontractor or team member of the incumbent (9),
  affiliate / lease / non-federal (5), unclear from the text (12). Exclusions are listed in `labels.json`.
- Every kept case passes the T1 leak filter (`labelDecision`): the model sees the opening paragraph and BACKGROUND
  only; DIGEST, DISCUSSION and both rulings are removed.
- Outcomes: 85 denied, 11 sustained, 4 dismissed. Decisions published 2010-2025, so all are before every model's cutoff:
  a memory check is needed before a score is read as judgment.

## The issue list (one main issue per case, from GAO's DIGEST)

| Issue | Meaning | Cases (first main issue) |
|---|---|---|
| OWN_PROPOSAL | the agency's evaluation of the incumbent's own proposal | 37 |
| AWARDEE_PROPOSAL | the evaluation of the winner's technical proposal | 15 |
| PAST_PERFORMANCE | past performance or corporate experience | 14 |
| COST_PRICE | cost or price realism / reasonableness | 13 |
| PROCEDURAL | jurisdiction, interested party, timeliness, no prejudice | 7 |
| AWARDEE_ELIGIBILITY | OCI, responsibility, bait-and-switch, key personnel, misrepresentation | 5 |
| SOLICITATION_TERMS | amendments, unstated criteria, set-aside, evaluation scheme | 3 |
| TRADEOFF | best-value tradeoff | 3 |
| DISCUSSIONS_EQUAL_TREATMENT | discussions or unequal treatment | 3 |

Where a DIGEST turns equally on two issues (for example "unreasonably evaluated quotations" of both offerors),
both are main issues. Other issues GAO also ruled on are `related_issues`.

## Scores

| Score | Meaning |
|---|---|
| Issue score | 1 for a main issue, 0.5 for a related issue, 0 otherwise. Bar: always naming the single best issue (`baselineIssue`). |
| Issue exact | share of cases where the named issue is a main issue |
| Outcome accuracy | sustained / denied / dismissed. Bar: always "denied" = 85%. |
| Sustained found | of the 11 sustained, how many the model called sustained |
| Answered | a missing or malformed answer scores 0 and is never dropped |

## Steps

```bash
npx tsx scripts/gao-incumbent-eval/build-cases.mts --file gao.csv --commit fc0791030c6bcc2d4c4368a777ab58df4f198f6d
```

```bash
NODE_USE_ENV_PROXY=1 OPENROUTER_API_KEY=proxy-injected npx tsx scripts/gao-incumbent-eval/run-eval.mts --only xiaomi/mimo-v2.6-flash
```

The build fails if any labelled case no longer passes the leak filter or changed outcome. Runs cost real money.
