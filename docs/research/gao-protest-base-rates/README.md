# GAO protest base rates (2026-12-13)

How often GAO sustains, denies or dismisses a bid protest, by year and by department, from the 5,659 published
decisions in `public.gao_protest_decisions` (dataset KMisener90/GAO-Bid-Protest-Dataset, CC BY 4.0, commit
`fc0791030c6bcc2d4c4368a777ab58df4f198f6d`, file SHA-256 `6a7e01c4…8dda`). Reproduce:

    npx tsx scripts/gao-protest-eval/base-rates.mts --file <GAO5kSplit_0.5Beta_CSV.csv> --commit fc0791030c6bcc2d4c4368a777ab58df4f198f6d

Output: `base-rates.json`. Labels come from the same rule labeller as the protest outcome test
(`src/lib/evals/gao-protest/outcome.ts`): an outcome is **confirmed** only when GAO's ruling line and its closing
ruling agree.

## Result

- **Confirmed outcomes: 2,814 of 5,659 decisions.** Sustained 232, denied 2,237, dismissed 345.
  **Sustain rate on the merits (sustained ÷ (sustained + denied)): 9.4%.** Dismissed: 12.3% of confirmed.
- **Ruling line only** (no closing ruling found; not mixed in): 510, with a sustain rate on the merits of 13.7%.
  Because that is higher than the confirmed rate, the confirmed rate may understate sustains somewhat.
- **Not labeled: 2,335**, each with its reason in `base-rates.json` (1,023 have lost their opening in the source,
  603 have no DECISION header, 513 are not protests, 120 have no ruling line, 52 have no text, 22 are unrecognized
  pages, 2 have a ruling and closing that disagree).
- By year, 2014-2025 (n per year 151-291): the merits sustain rate ranges from 6.4% (2025) to 12.2% (2018).
  2010-2013 have too few labeled decisions (6-26) to read.
- By department (confirmed n ≥ 100): Defense 7.7% (n 1,429), Veterans Affairs 8.8% (257), Homeland Security 17.7%
  (170), GSA 7.1% (125), Health and Human Services 11.5% (103). Smaller departments are in the JSON; with n under
  100, one or two decisions move the rate by several points.

## Limits

- Published decisions only. GAO's own annual sustain rate also counts unpublished decisions, so these are not GAO's
  reported rates and should not be presented as them.
- Department comes from the decision's opening paragraph; 229 confirmed decisions name none ("not stated").
