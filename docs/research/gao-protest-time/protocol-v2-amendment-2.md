# Study 5, protocol v2 amendment 2: identify incumbents through the SAM.gov award notice (third pass)

**Registered 2026-12-12, before any SAM.gov lookup for this amendment has run.** Eric chose this step ("2") after the second pass.

What was known when this was written:
- the first registered pass: 36 decidable (21 YES / 15 NO), `score-v2.json`;
- the second registered pass: +2 decidable (1 / 1), 38 in total, `score-v2b.json`.

Both stand as recorded. This is a **third, registered pass**, reported on its own and never as a revision of the first two.

## What does not change

- **Population:** the same fixed 100. No case is added or dropped.
- Every case already identified, ambiguous or decided in pass 1 or 2 keeps its result.
- **Dates, end date at filing (E0), outcomes, the bridge rule, what is reported:** exactly as in `protocol-v2.md`.
- **Action history:** USAspending's public per-award download, as before.

## Scope

- Only the **49** protests still marked "no incumbent identified" after pass 2.
- Of those, the **41** whose decision names a solicitation number can be looked up. The 8 that name none stay UNDECIDABLE.

## The new identification rule (rule 4, applied after rules 1-3 failed)

1. **Award notice.** For each solicitation the decision names, find SAM.gov **award notices** whose solicitation number (upper
   case, letters and digits only) equals it.
   - **Cache first:** Mindy's `sam_opportunities` table (read-only; matched on `solicitation_number`, award notices or rows with
     an awardee).
   - **Then live:** a SAM.gov Opportunities API search by `solnum`, notice type `a`, posted in [F − 330 days, F + 30 days].
     That is one call per case, and at most 60 live calls in all.
   - Kept from each notice: award number, awardee, award date, and the office code. The office code is the first 6 letters and
     digits of the award number; if there is no award number, it is the last element of the notice's `fullParentPathCode`.
   - **A notice whose awardee matches the protester is dropped.** The protested award went to someone else, so such a notice is
     not the protested award.
   - If no notice is found, the case is UNDECIDABLE: "no award notice found". A missing notice is never read as "no award".
2. **Incumbent.** Using public USAspending, the same recipient search as v2 rule 1 (contracts and IDVs, up to 30 pages), find an
   award that:
   - goes to the protester (v2 name rule);
   - has a PIID starting with **the award notice's office code**;
   - was live at F (start ≤ F, end ≥ F − 30 days);
   - is not the protested award itself.
3. **Ties and ambiguity:** as in v2, with the soonest-ending award on or after F, and a 30-day rule.

What this adds over rule 1: in rule 1 the office came from the solicitation number. Here it comes from the award actually made.
They differ when the solicitation number is not in agency-office form (for example `SSARFQ…`, `DESOL0…`, `DJM17A…`), or when a
different office made the award.

## How it runs

- **Local (needs the SAM key):** `scripts/gao-protest-time/sam-award-notices.mts`.
  - `--dry-run` reads the cache only (read-only) and prints how many cases would need a live call. No live call is made.
  - The real run writes `docs/research/gao-protest-time/sam-award-notices.json` and nothing else.
  - The SAM key comes from `.env.local` and is never printed or logged. There are no database writes.
- **Then (public data only, any session):** `identify-sam.mts` → `history.mts --pass c --max-wait-min 90` → `score.mts --pass c`,
  writing `identified-v2c.json`, `history-v2c.json`, `cases-v2c.csv` and `score-v2c.json` (`by_pass`: v2 / v2b / v2c).
  *Command note, 2026-12-22: use `--pass sam`, not `--pass c`. `c` was later given to protocol v3. No rule changed, and this
  pass has no committed results.*

## Limits stated in advance

- SAM.gov coverage of older notices (most of these protests are 2014-2019) is unknown before the run. The real run reports how
  many cases found a notice.
- An award notice names the winner, not the incumbent. The office link assumes the incumbent was bought by the same office.
- Name matching still misses renamed or acquired firms.
- Timing is not cause.
- Realistic yield is small: rule 1 already used the solicitation's office for most of these 41. The gain comes mainly from cases
  where the award office differs from it.
