| Date | Area | Fix | Proof anchor | Verified | Status |
|---|---|---|---|---|---|
| 2026-11-30 | Billing / Teams Lifetime | Refresh of #2219, forward fix only. A paid manual invoice for "Mindy Teams Lifetime" (matched by product id) grants Team + Pro on `invoice.paid`, records the grant and provisions the workspace; a failed grant returns 500 so Stripe retries. An account that already has Team (the one existing buyer was granted manually) is left untouched: no rewrite, no duplicate audit row. | `already_has_team` → `src/lib/billing/lifetime-team.ts` | `lifetime-team.unit.test.ts` | ACTIVE |
