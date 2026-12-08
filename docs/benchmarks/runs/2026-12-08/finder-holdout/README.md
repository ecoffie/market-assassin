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
