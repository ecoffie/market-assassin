# Outcome Loop: a second identity path for negotiated awards (design note, no build)

**Status:** proposal. Build only if the oracle (`scripts/acceptance/outcome-oracle.mts`) shows that awards with no solicitation identifier are the majority for the firms we know. Its "Negotiated / no-id majority" line answers that per firm.

## Why

The Outcome Loop links a pursuit to its result through the **solicitation number**: the pursuit's notice → SAM award notice (primary) → warehouse corroboration. Most GovCon Giants work is **negotiated**: sole-source 8(a), task orders on a vehicle the firm holds, and other awards made without a public solicitation. Those awards often carry no solicitation identifier and no SAM award notice. So the loop can never say "won" for them, however correct it is. The oracle's coverage-ceiling number measures that gap directly.

## The second path: match on the award, not the solicitation

A pursuit can carry an **award identity** instead of, or alongside, a solicitation identity:

- **Contract number (PIID)**, plus the parent IDV PIID for an order. These are the same numbers the capability statement and MRR now print ("0063 (order under W900KK19D0001)").
- Optionally the **USAspending award id** (`CONT_AWD_…` / `CONT_IDV_…`), when the customer picks the award from a list.

Resolution for an award identity:
1. Look up the award in the warehouse by (PIID, parent PIID), CONT_ only, each txn once.
2. If the awardee UEI equals the customer's profile UEI, the outcome is **won**, evidence class **CONFIRMED**, source `usaspending_award`, with a link to the award page.
3. If the award exists with another awardee, the outcome is **awarded_other**. It is never **lost** unless the pursuit was Submitted. This is the same rule as today.
4. If nothing is found, the outcome is **not_established** with the reason `award_not_found`. It is never "no award yet": an award identity is something the customer says already exists.

Never inferred:
- No fuzzy matching on titles, descriptions or amounts.
- A short PIID alone (e.g. "0063") matches only together with its parent, because short order numbers recur across vehicles at one office (#2672 §9).

## Where the award identity comes from (in order of trust)

1. **The customer picks it:** "I won this" on a pursuit opens the firm's own recent awards (the capstat `firm-awards` read, CONT_ only). One click links it. This is the cleanest path, and it is a confirmation, not an inference.
2. **A known vehicle:** a pursuit created from a task order under a vehicle the firm holds carries the parent PIID. A later order on that parent to the firm is a CANDIDATE only, until the customer confirms it.
3. **Never** from email, documents or chat text without the customer's confirmation.

## What changes (if built)

- `pursuit_outcomes` keeps its shape. The `awards` jsonb already carries `piid` and `source`, and `evidence_class` already has CONFIRMED / CANDIDATE.
- A pursuit needs somewhere to store its award identity, either `user_pipeline` metadata or a small column. A column is a **migration**, so it needs Eric's OK and Agent 4 review, and is applied only with `--only`.
- The resolver gains an `awardIdentity` branch next to the solicitation branch, with the same classifier. The oracle extends to run both paths and report coverage before vs after.

## Non-goals

- No customer contact. No auto-linking without confirmation. No change to how a solicitation-identity pursuit resolves today.
- No new data source: warehouse awards only, read cache-first and FY-bounded, with the same byte caps as today.
