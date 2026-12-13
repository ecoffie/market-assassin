# Before you file a GAO bid protest: what 5,659 decisions say

*Mindy Institute study draft, 2026-12-13. Not published. Publishing is Eric's call.*

## What to do differently

1. **Expect to lose on the merits.** GAO sustained **9.4%** of the published protests it decided on the merits
   (232 sustained, 2,237 denied, 2009-2025). File because the record shows a real error, not as a negotiating move.
2. **Know your agency's history before you file.** The sustain rate varies by department: Homeland Security **17.7%**
   (n = 170), Health and Human Services 11.5% (103), Veterans Affairs 8.8% (257), Defense 7.7% (1,429), GSA 7.1% (125).
3. **If you are the losing incumbent, plan for a delay, not a reversal.** In registered cases where the incumbent
   protested losing the follow-on, **about 6 in 10 kept working under an extension or bridge** (59.7% leaving out
   routine option exercises; 47.7-70.6%). The median time added was **5 months**.
4. **If you won and a competitor protests, plan for the incumbent to stay on.** When another bidder protested, the
   incumbent kept working in 7 of 9 decidable cases (77.8%; small sample, 45.3-93.7%). The stay often extends them,
   whoever filed.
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
  (`docs/research/gao-protest-time/protocol-v3-amendment-2.md`, commit `85a2bb52`). The incumbent's contract was
  identified from USAspending, and its transaction history was read for extensions, options and bridges. Two
  independent reviewers checked every case selection. Results: draft PR #3255, `score-v3.json`.

| Group | Decided cases | Kept working (any extension) | Leaving out option-only | Median months added |
|---|---|---|---|---|
| Incumbent protested its loss (headline) | 82 of 320 | 67.1% (56.3-76.3%) | 59.7% (40/67; 47.7-70.6%) | 5.0 |
| Another bidder protested | 11 of 77 | 81.8% (52.3-94.9%) | 77.8% (7/9; 45.3-93.7%) | 4.0 |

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
- **The delay study decided 93 cases, not the 150 it aimed for.** Most undecided cases are ones where the
  incumbent's contract could not be identified, not unclear outcomes. A fourth identification rule failed its own
  accuracy check (right only 12 of 25 times) and was left out, as the protocol required.
- **Count history.** An earlier pilot count (2026-12-10) found 18 decidable of the original 100. That pilot had no
  transaction histories; 20 cases could not be told. The registered pass read those histories and decided 36. The
  registered numbers supersede the pilot.
- **"Any extension" includes routine option exercises.** The column leaving them out is the fairer headline.
