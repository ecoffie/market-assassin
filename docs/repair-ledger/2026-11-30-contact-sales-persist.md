| Date | Area | Fix | Proof anchor | Verified | Status |
|---|---|---|---|---|---|
| 2026-11-30 | Sales / pilot application form | /gov audit item 4. /api/contact-sales (the pilot application) went to Slack only. It is now saved to `leads` (source contact-sales or contact-sales-gov) BEFORE Slack; either one landing is a success for the visitor, and only both failing returns the email fallback. A returning visitor is appended if `leads.email` is unique. | `saveContactSalesLead` → `src/lib/sales/contact-sales-store.ts` | `src/app/api/contact-sales/route.unit.test.ts` | ACTIVE |
