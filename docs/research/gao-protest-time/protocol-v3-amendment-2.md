# Study 5, protocol v3 (amendment 2): 150 decidable cases

**Status: registered before any v3 data is collected.** The registration time is the commit that adds this file. Nothing in
this file may change after the first v3 query or download; if something must change, stop and write amendment 3.

**Who runs it:** a local Claude session on Eric's Mac. It has the credentials this needs: BigQuery through the local gcloud
login, plus the repo's `.env.local`. Cloud sessions have no credentials and must not run it.

**Asked by Eric, 2026-12-12:** "I want the results not half ass it. Lets make a md file so I can give it to a local agent to
run and get back 150 cases".

---

## 0. Ground rules (read first, follow throughout)

1. **Read-only everywhere.**
   - BigQuery: SELECT only, with a dry run before every query.
   - USAspending: the public API and per-award downloads only.
   - No production database writes, no Supabase writes, no live SAM.gov calls, no emails.
2. **Never print** credentials, tokens, cookies, `.env.local` values or personal email addresses.
3. **Work on the study branch.**
   - Branch: `research/gao-protest-timing-50`, which is draft PR #3255.
   - Use one new worktree for this task. Link the env with `npm run env:link-worktree -- <absolute worktree path>`.
   - Run `npm ci` in the worktree.
   - `git pull` before every commit, and push only through the pre-push gate (never `--no-verify`).
   - Never merge anything and never touch `main`.
4. **Registration comes first.** Before step 1, copy this file unchanged into the branch at
   `docs/research/gao-protest-time/protocol-v3-amendment-2.md`, commit it on its own and push it. Collect nothing until
   that push has landed.
5. **Never decide anything by its result.**
   - No case is added, dropped, re-labelled or re-matched by hand after its outcome is known.
   - The stopping rule (section 6) counts decidable cases only, never YES or NO.
6. **Unknown is never zero.** An answer that is missing, capped or errored is UNDECIDABLE with a written reason, never a NO.
7. **Spend limits.**
   - Stop and report if any single BigQuery dry run shows more than **100 GB**, or the run's total scanned bytes pass **1 TB**.
   - Pace USAspending at no more than 2 requests per second, and back off on 429.
8. **Stop and report rather than improvise** if a step's input is missing, a gate fails or a rule can't be applied as written.

---

## 1. Why the population must widen (measured 2026-12-12, before registration)

Source: the pinned GAO dataset (KMisener90/GAO-Bid-Protest-Dataset, commit `fc0791030c6bcc2d4c4368a777ab58df4f198f6d`,
`GAO5kSplit_0.5Beta_CSV.csv`, CC BY 4.0).

- 7,004 decisions, published 2009 to 2025.
- 1,528 decisions mention "incumbent".
- About 288 loosely read as "the protester is the incumbent". The strict rule used for the original 100 found 148, and
  hand review kept 100 of them.
- v1 and v2 decided about **38%** of cases (38 of 100).

So incumbent-protester cases top out at about 200, which is roughly 75 decidable at the current yield. **150 decidable cases
needs a second population and a better identification yield.** This amendment adds both and keeps them apart in reporting.

---

## 2. Populations (strata)

| Stratum | Who protested | The question it answers | Cases |
|---|---|---|---|
| **A** (the original question) | The incumbent protested losing the follow-on award | Does the losing incumbent's protest buy it time? | The fixed 100 (already scored, never re-scored) plus every new verified case (section 3) |
| **B** (new) | Another offeror protested; the decision names the incumbent | While an award is under protest, does the incumbent keep working? | A seeded random draw (section 6) |

- Both strata use the same dates, windows, outcomes and rules (`protocol-v2.md` and `decide.ts`, unchanged).
- They are **reported separately and then combined**. Stratum A stays the headline for the original question.
- Stratum B answers a different question. Under the CICA stay, the incumbent is often kept on whoever protests, so B is
  useful for Mindy's recompete timing. It must never be presented as answering A's question.

---

## 3. Building the new cases

### 3.1 Candidates

From the pinned dataset, select **award protests**: an award, task order, BPA call or selection decision. Exclude
solicitation-terms-only protests, size or status protests, and cost claims. Then apply these filters:

- **Stratum A candidates:** a sentence identifies the protester as the incumbent. Use the loose patterns that were measured:
  - `<protester> … (is|was) the incumbent`
  - `incumbent contractor, <protester>`
  - `the protester … (is|was) the incumbent`
  - `<protester> …, the incumbent`

  Exclude the 148 decisions already screened for the original 100. Their B-numbers are in
  `scripts/gao-incumbent-eval/labels.json`, under both the labels and the exclusions.
- **Stratum B candidates:** the decision names a firm as the incumbent, and that firm is not the protester. Examples:
  "X, the incumbent", "the incumbent contractor, X", "X has performed the work since". Exclude every Stratum A candidate.

Write `docs/research/gao-protest-time/candidates-v3.json`. Each row holds:
- B-number, case name, published date (D);
- stratum;
- the matched sentence, verbatim;
- the incumbent name as written.

### 3.2 Verification (two readers, independent)

Every candidate is read by two separate subagents. Neither sees the other's answer, and neither sees anything from USAspending.

- **Labeller:** reads the decision text and returns:
  - KEEP or EXCLUDE;
  - the incumbent's exact name;
  - the solicitation number(s);
  - the awarding agency and sub-agency as the decision states them;
  - the filing date if the text states a full date;
  - a one-line quote as evidence.

  Exclusion reasons, as in the original 100:
  - another firm was the incumbent (A only);
  - the protester was only a subcontractor or team member;
  - affiliate, lease or non-federal work;
  - not an award protest;
  - unclear from the text.
- **Verifier:** gets only the decision text and the labeller's KEEP/EXCLUDE plus the quote, and tries to refute it.
  It returns CONFIRM or REJECT.
- A case is **kept only on KEEP + CONFIRM**. Anything else is excluded with its reason, and nothing is resolved by hand
  afterwards.

**Calibration gate, before the new cases.** Run both readers on 30 of the original 100 (seeded by
`sha256('study5-v3-calib:'+B-number)`, lowest 30). Their incumbent name must match `labels.json`'s verified case in at least
**27 of 30**. If it doesn't, stop and report: the readers aren't reliable enough.

Write `docs/research/gao-protest-time/population-v3.json` with the kept cases, the excluded cases and their reasons, and the
calibration result.

---

## 4. Identifying the incumbent contract (rules 1, 3 and 4)

New cases go through these rules in order. The original 100 are not re-identified. The first rule that gives exactly one
award wins.

1. **Rule 1, office code (v2, unchanged):** recipient name match, plus a PIID starting with the solicitation's office code,
   plus live at F. Use `identify.mts`'s logic.
2. **Rule 3, solicitation link (amendment 1, unchanged):** BigQuery `solicitation_identifier` link, then the incumbent from
   the linked offices.
3. **Rule 4, agency and name (new):** BigQuery `market-assasin.usaspending.awards`. The awards must meet all of these:
   - the recipient name matches the incumbent by v2's name rule;
   - the awarding sub-tier agency equals the sub-agency the labeller recorded, after normalising (e.g. "Department of the
     Army" ↔ "DEPT OF THE ARMY");
   - live at F (earliest start ≤ F, and latest end ≥ F − 30 days);
   - not awarded under the protested solicitation.

   Exactly one award must qualify. Use v2's tie rule (the end date falling soonest on or after F). Two different awards whose
   end dates fall within 30 days of each other, or candidates in more than one sub-agency, make the case
   **UNDECIDABLE (ambiguous)**.

**Rule 4 validation gate, before rule 4 touches any new case.** Run rule 4 alone on the **40 incumbents v2 identified**
(`identified-v2.json`, rules office and pilot). Identification doesn't depend on outcomes, so this is fair.
- Rule 4 must pick the same award (PIID) in at least **36 of 40**, counting only the cases where rule 4 returns an award.
- It must return an award in at least **24 of 40**.
- If either fails, rule 4 is **not used**: report it, and identify the new cases with rules 1 and 3 only.

Write `docs/research/gao-protest-time/identified-v3.json`, with the same shape as `identified-v2.json` plus `stratum`, and the
rule used. Put rule 4's validation result in `rule4-validation-v3.json`.

---

## 5. Histories and outcomes (unchanged rules)

- Add `--pass c` to `history.mts` and `score.mts`. It reads `identified-v3.json` and writes `history-v3.json`,
  `cases-v3.csv` and `score-v3.json`.
- Change file paths and labels only. **Do not edit `decide.ts`.** The unit tests in
  `tests/unit/gao-protest-time-decide.unit.test.ts` must still pass unchanged.
- Always pass `--max-wait-min 90`.
- The bridge-search cap stays at **100 results**. A capped search is UNDECIDABLE ("bridge search capped"), as in v2.
- F, D, window W, E0, YES / NO / NOT AT RISK / UNDECIDABLE: exactly as in `protocol-v2.md`.

---

## 6. Order and stopping rule

1. **Stratum A:** process every kept new case.
2. **Stratum B:** order the kept cases by `sha256('study5-v3-B:'+B-number)`, lowest first, and process them in **batches of 50**.
3. After each batch, count **decidable at-risk cases (YES + NO)** across all passes:
   - v2 = 36;
   - v2b = 2;
   - all of v3, both strata.
4. **Stop after the first batch where that total reaches 150 or more,** or when Stratum B runs out. Always finish the whole
   batch you are in.
5. The count never looks at YES versus NO. Stopping on a result would bias the rate.

If Stratum B runs out before 150, report the total reached. The population is not widened again under this amendment.

---

## 7. What to report (put it in `findings.md`, a new top section, and in `score-v3.json`)

- **Counts at every step, per stratum:**
  - candidates;
  - kept or excluded, by reason;
  - the calibration and rule 4 gate results;
  - identified, by rule;
  - ambiguous;
  - NOT AT RISK, YES, NO;
  - UNDECIDABLE, by reason.
- **The rate, YES / (YES + NO), with a 95% Wilson interval, each with and without option-only cases:**
  - Stratum A (100 + new);
  - Stratum B;
  - combined, labelled "A + B: different questions, pooled for timing only".
- **Months added:** median and range, by stratum and by type (option, extension modification, bridge).
- **By GAO outcome** (denied, sustained, dismissed): descriptive only.
- **Passes kept apart:** v2 (first registered pass), v2b (second), v3 (third). Never presented as one original result.
- **Whether the 150 target was met**, stated plainly.
- **Limits:** timing is not cause; F is often estimated; name matching misses renamed or acquired firms; Stratum B is a
  different question.

---

## 8. Finish

1. Commit everything under `docs/research/gao-protest-time/` and the two script changes to `research/gao-protest-timing-50`.
   Run `git pull` first.
2. Push through the pre-push gate.
3. Post a comment on PR #3255 with the section 7 headline table and the commit SHA. End it with:
   ```
   ---
   _Generated by [Claude Code](https://claude.ai/code)_
   ```
4. Report to Eric:
   - the commit SHA;
   - the table from section 7;
   - both gate results;
   - total BigQuery bytes scanned;
   - anything that stopped or was skipped, and why.
5. Do not merge and do not mark #3255 ready. Independent review comes next.

---

## 9. Registration

- Pre-registered on `claude/kind-lovelace-brbw9s` by the coordinating cloud session before any v3 collection. The commit SHA
  is in the ledger row for 2026-12-12.
- The local session copies this file unchanged to the study branch as its first commit (ground rule 4).
