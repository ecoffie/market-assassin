| Date | Area | Fix | Proof anchor | Verified | Status |
|---|---|---|---|---|---|
| 2026-11-30 | Gov site / old market-research pages | /gov audit items 1-2: /agency (sign-in sent no password and always returned 400) and /gov/market-research (old workspace: no sign-in link, no CUI warning, requirement text in a GET query, "Data as of" date, a `?? 0` count) redirect (307) to /app/market-research. | `'/gov/market-research': '/app/market-research'` → `src/lib/seo/gov-workspace-redirects.ts` | `gov-workspace-redirects.unit.test.ts` (wired into next.config, first rule, no loop) | ACTIVE |
