# Before you file a GAO bid protest: what 5,659 decisions say

*Mindy Institute study draft, 2026-12-13; protest-delay figures corrected 2026-12-23. Not published. Publishing is
Eric's call.*

## What to do differently

1. **Expect to lose on the merits.** GAO sustained **9.4%** of the published protests it decided on the merits
   (232 sustained, 2,237 denied, 2009-2025). File because the record shows a real error, not as a negotiating move.
2. **Know your agency's history before you file.** The sustain rate varies by department: Homeland Security **17.7%**
   (n = 170), Health and Human Services 11.5% (103), Veterans Affairs 8.8% (257), Defense 7.7% (1,429), GSA 7.1% (125).
3. **If you are the losing incumbent, plan for a delay, not a reversal.** In registered cases where the incumbent
   protested losing the follow-on, **about 2 in 3 kept working under an extension or bridge** (28 of 42, 66.7%,
   leaving out routine option exercises; 51.6-79.0%). The median time added was **4 months**. This does not show that
   the protest caused the extra time.
4. **If you won and a competitor protests, plan for the incumbent to stay on.** When another bidder protested, the
   incumbent kept working in 5 of 6 confirmed cases, too few to give a rate. Treat it as a possibility to plan for,
   not a likelihood.
5. **Ask an AI for these numbers carefully.** A general chatbot can quote "sustain rates" from memory. Ask it for its
   source and the years covered. GAO's own annual "effectiveness rate" counts different things (see Limits), so
   numbers from different sources are not comparable.

## The data

- **Decisions:** 5,659 published GAO bid protest decisions, May 2009 to Dec 2025. Source: the public KMisener90
  GAO Bid Protest Dataset (CC BY 4.0, commit `fc07910`, file SHA-256 `6a7e01c4…8dda`). Now loaded in Mindy
  (`public.gao_protest_decisions`, 5,659 rows, verified 2026-12-13).
- **Outcomes:** labelled by rule. An outcome counts only when GAO's ruling line and its closing ruling agree:
  2,814 decisions. Another 510 have a ruling line only and are reported separately. 2,335 could not be labelled
  (mostly decisions whose text lost its opening in the source); each is counted with its reason.
  Reproduce: `scripts/gao-protest-eval/base-rates.mts`; results `docs/research/gao-protest-base-rates/`.
- **Does a protest buy the incumbent time?** Registered study, protocol written before any data was collected
  (protocol v3 amendment 2, `docs/research/gao-protest-time/protocol-v3-amendment-2.md`). The incumbent's contract was
  identified from USAspending, and its transaction history was read for extensions, options and bridges. Two
  independent reviewers checked every case selection. Each decided case's contract was then read against its GAO
  decision: of 93, 60 had the right contract, 19 the wrong one and 14 were doubtful. Only the 60 are counted below.
  Reproduce: `docs/research/gao-protest-time/contract_audit_score.py`.

| Group | Confirmed cases | Kept working (any extension) | Leaving out option-only | Median months added |
|---|---|---|---|---|
| Incumbent protested its loss (headline) | 52 of 320 | 73.1% (38/52; 59.7-83.2%) | 66.7% (28/42; 51.6-79.0%) | 4.0 |
| Another bidder protested | 8 of 77 | 7 of 8 | 5 of 6 | too few to rate |

Ranges are 95% Wilson intervals.

## Where Mindy fits

Mindy holds the 5,659 decisions and the base rates above. It can give a contractor the sustain rate for the agency
in front of them, and the typical delay, with the source. A general chatbot without this data has to rely on memory
or a web search.

## Limits

- **Published decisions only.** Unpublished dismissals and withdrawn protests are missing. GAO's annual
  "effectiveness rate" also counts corrective action, so it is much higher than a sustain rate. Do not compare the
  two.
- **The ruling-only group has a higher sustain rate** (13.7%) than the confirmed group. The confirmed 9.4% may
  understate sustains somewhat.
- **The delay study has 60 confirmed cases, not the 150 it aimed for.** It decided 93, but 33 of those used a wrong or
  doubtful contract and are left out. Most other cases are undecided because the incumbent's contract could not be
  identified. The check was not perfectly blind: the readers were not given outcomes, but their searches showed some
  later awards. A fourth identification rule was left out; its accuracy test used the same contract matches, so that
  test's result is not reliable either.
- **Count history.** An earlier pilot count (2026-12-10) found 18 decidable of the original 100. That pilot had no
  transaction histories; 20 cases could not be told. The registered pass read those histories and decided 36. The
  registered numbers supersede the pilot, and the confirmed-contract figures above supersede both.
- **"Any extension" includes routine option exercises.** The column leaving them out is the fairer headline.
