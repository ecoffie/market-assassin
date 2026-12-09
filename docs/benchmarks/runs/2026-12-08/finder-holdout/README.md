# Follow-on finder held-out test set (2026-12-08)

An unseen, hand-labelled test set for the follow-on finders (#3152 and #3160). None of these parents appears in
`scripts/incumbent-eval/labels.json` or `labels-postcutoff.json`, and none was used to build or tune either finder.

- Labels: `scripts/incumbent-eval/labels-holdout.json` (86 labelled: 27 KEPT, 20 LOST, 4 PENDING, 35 EXCLUDED; **47 scorable**).
- Frozen inputs: `parents-{a,b}.json` and `candidates-{a,b}.json` here (labelled parents only, frozen from USAspending
  on 2026-12-08). The full build output in `scripts/incumbent-eval/out/` is git-ignored.
- Batch a: seed `finder-holdout-v1`, parents ended 2023-04..2023-12. All 50 parents not already labelled are labelled.
- Batch b: seed `finder-holdout-v1-b`, parents ended 2022-07..2023-03. The first 36 of 120 are labelled in file order.

How to score a finder: for each KEPT/LOST label, run the finder on the parent and compare the follow-on it picks
(`followon`) and its kept/lost call with the label. Report kept-right, lost-right, false kept and false lost, and
how many it left without a follow-on. PENDING and EXCLUDED are not scored. A finder that names a different award
for the same work with the same winner counts as right on the outcome; the follow-on match is reported separately.

Cases worth a look: `W81K0417C0005` (winner may be an affiliate of the incumbent) and `28321317C00060003` (a JV
partner won) are EXCLUDED, not scored. Several MDA and NASA cases moved into consolidated vehicles (TEAMS-Next,
NASA Protective Services) and are labelled LOST with the `CONSOLIDATION` attribute.

## Scores and caveats (2026-12-09)

Scores are posted on #3164 (Reviewer A). On live public USAspending: #3164 head `258a7e03` 32/47, main with #3152 26/47,
baseline before #3152 24/47. Labels were not changed after scoring.

- The frozen candidate rows here have no place-of-performance state or office, so an offline run cannot exercise
  location or hand-off rules (both finders score 25/47 offline). Score finders on the live run; a future freeze should
  carry those fields.
- Two misses the finders share, checked against the records: `PBGC01CT170002` is a multi-manager round (eight awards
  `16PBGC24C0033`-`0040` the same month; Colchester holds `0040`), so the label stays KEPT. `W911QY18C0209`'s new false
  lost picks a $0.4M Raytheon order for a $25M contract; the label rests on a same-office/PSC inference (medium).
