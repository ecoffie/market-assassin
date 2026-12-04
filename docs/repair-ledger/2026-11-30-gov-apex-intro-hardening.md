| Date | Area | Fix | Proof anchor | Verified | Status |
|---|---|---|---|---|---|
| 2026-11-30 | Gov site / APEX introduction form | /gov audit item 3. The team alert is awaited and its result checked (it was fire-and-forget). A hidden honeypot field and a generous per-IP rate limit (30/hour, shared booth IPs) stop scripted floods. If `leads.email` is unique, a counselor's second introduction is appended to the existing row's context instead of failing. | `mergeIntroduction` → `src/lib/gov/apex-intro.ts` | `src/app/api/gov/apex-intro/route.unit.test.ts` | ACTIVE |
