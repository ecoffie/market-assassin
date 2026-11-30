| Date | Area | Fix | Proof anchor | Verified | Status |
|---|---|---|---|---|---|
| 2026-11-30 | Market research / demo presets | ACC pilot: an ACC-Orlando demo preset sits next to the DHA one. It names office W900KK (public DoDAAC), NAICS 541330 and PSC R425, claims no specific notice, and the presets live in a tested lib instead of the component. | `Load ACC-Orlando demo inputs` → `src/lib/mrr/workspace-demo-presets.ts` | `workspace-demo-presets.unit.test.ts` (real normalizer resolves W900KK) | ACTIVE |
