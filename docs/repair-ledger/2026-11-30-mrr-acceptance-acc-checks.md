| Date | Area | Fix | Proof anchor | Verified | Status |
|---|---|---|---|---|---|
| 2026-11-30 | Market research / acceptance | ACC pilot item 4: the MRR acceptance script now also grades the ACC fixes on the rendered report. A §12 failure reason must be plain prose (#2809), an office-scoped §9 zero must name a real office, and office awards must say how many descriptions name the work (#2813). | `s9-code-only-not-prior-purchases` → `src/lib/mrr/acceptance-checks.ts` | `acceptance-checks.unit.test.ts` (synthetic old-defect cells fail) | ACTIVE |
