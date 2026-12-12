# Study 5, protocol v2 amendment 1: identify incumbents through the protested solicitation (second pass)

**Registered 2026-12-11, before any query in this amendment has run.**

The v2 result (36 decidable: 21 YES / 15 NO; `score-v2.json`, `cases-v2.csv`) was known when this was written. That result
stands as the **first registered pass**. This amendment is a **second, registered pass**. If it brings the total to 50 decidable
cases, it is reported as the second pass, never as the original result.

## What does not change

- **Population:** the same fixed 100 protests. No case is added or dropped.
- **Decided cases stay decided.** The 40 incumbents identified in v2 and their outcomes (YES / NO / NOT AT RISK) are not
  re-identified or re-scored.
- The ambiguous 5 are out of scope; they stay ambiguous.
- **Dates (F, D, window W), end date at filing (E0), outcomes and what is reported:** exactly as in `protocol-v2.md`.
- **Action history:** USAspending's public per-award download, as in v2. BigQuery is used for identification only.

## Scope of this pass

Only the **55 protests v2 could not identify**. Of those, the **47 whose decision names a solicitation number** can be reached.
The 9 that name none stay UNDECIDABLE ("no solicitation number"), and so does every case this pass cannot link.

## The new identification rule (rule 3, applied after rules 1-2 of v2 failed)

1. **Follow-on link.** In BigQuery `market-assasin.usaspending.awards`, find the awards whose `solicitation_identifier`
   (upper-cased, letters and digits only) equals the decision's solicitation number, compared the same way. Those are the
   awards made under the protested solicitation. Record their `awarding_office_code` set, how many there are, and their first
   action date.
   - If no award links, the case is UNDECIDABLE: "solicitation not found in the warehouse".
   - The warehouse's transactions start on 2015-10-01. An older solicitation links only if its awards have later actions.
     A missing link is never read as "no award".
2. **Incumbent.** Find the awards from any office in that set whose recipient name matches the protester. The name rule is v2's:
   upper case; cut at `--`, `;`, ` D/B/A `, ` DBA `; drop `. , ' &` and the suffix words; then exact match or one name is a
   word-prefix of the other.
   - The award must be live at F: earliest `pop_start_date` ≤ F, and latest `pop_end_date` ≥ F − 30 days.
   - Awards made under the protested solicitation itself are excluded: the follow-on is not the incumbent contract.
3. **Ties and ambiguity**, as in v2:
   - choose the award whose end date falls soonest on or after F;
   - if two different awards' end dates fall within 30 days of each other, the case is UNDECIDABLE ("ambiguous incumbent");
   - candidates in **more than one office** of the set, with no single soonest-ending award, are also ambiguous.

## How it runs

- `scripts/gao-protest-time/bq-job.mts` writes the read-only SQL with the 47 cases built in. The input comes from
  `identified-v2.json`, which is committed, so it is fixed before the query.
- The query runs as a **Codex Local job: a dry run first** (it reports the bytes billed), **then the run**.
  - Read-only: SELECT only, no DDL or DML, no tables created. No live SAM.gov calls.
  - The result is exported as CSV to `docs/research/gao-protest-time/bq-solicitation-link.csv`.
- `scripts/gao-protest-time/identify-bq.mts` applies the rule above to that CSV and writes `identified-v2b.json`.
  `history.mts --pass b` and `score.mts --pass b` then write `cases-v2b.csv` and `score-v2b.json`.
- **Report:**
  - first pass and second pass side by side;
  - the combined total, labelled "first + second registered pass";
  - for the second pass alone: how many it linked, identified, decided, and left undecidable, with reasons.

## Limits stated in advance

- `solicitation_identifier` fill rate in the warehouse is unknown before the run. The query reports it for the linked awards.
- Linking through the follow-on's office assumes the incumbent was bought by the same office. A re-competition moved to another
  office stays unidentified.
- Name matching still misses renamed or acquired firms.
- Timing is not cause.
