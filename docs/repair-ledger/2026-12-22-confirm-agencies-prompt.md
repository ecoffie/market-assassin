| Date | Area | Fix | Proof anchor | Verified | Status |
|---|---|---|---|---|---|
| 2026-12-22 | Agency boundary for existing customers | Agency lists saved before `agencies_source` existed are unmarked, so nothing enforces them, and nothing in the row says who chose them. The setup notice now asks the customer: only these agencies, or others too. Nothing changes until they answer. | `offer.agencies, agencies_source: 'user_confirmed'` → `src/app/api/app/targeting-status/route.ts` | Route and component tests. No screenshot is attached, and it has not been seen in a signed-in session. | PR |
