# Search depth replay: Section A (plumbing, C1-C8)

Candidate set: Mindy MCP get_expiring_contracts on production, NAICS 238220, national, 18-month window (2026-11-28 through 2028-05-28), paged by month window; 926 of the 936 matching records. Public federal award records only.

## OLD (main): first 50 by end date, lookups ordered within them

| Prompt | Matching | Ranked | Looked up | Past the first 50 by end | Looked-up end dates | Set-aside rows in top 10 | 1-2 recorded offers in top 10 |
|---|---|---|---|---|---|---|---|
| C1 | 926 | 50 | 50 | 0 | 2026-11-30 → 2026-12-08 | 5 | 6 |
| C2 | 881 | 50 | 50 | 0 | 2026-11-30 → 2026-12-08 | 5 | 6 |
| C3 | 926 | 50 | 50 | 0 | 2026-11-30 → 2026-12-08 | 5 | 6 |
| C4 | 926 | 50 | 50 | 0 | 2026-11-30 → 2026-12-08 | 5 | 6 |
| C5 | 315 | 50 | 50 | 0 | 2026-11-30 → 2026-12-31 | 5 | 3 |
| C6 | 238 | 50 | 50 | 0 | 2026-11-30 → 2026-12-29 | 8 | 8 |
| C7 | 296 | 50 | 50 | 0 | 2026-11-30 → 2026-12-30 | 1 | 0 |
| C8 | 926 | 50 | 50 | 0 | 2026-11-30 → 2026-12-08 | 5 | 6 |

Contracts in the top 10 of 6+ of the 8 prompts: **6** (W911S824C0002 ×7, W91QV125CA088 ×6, FA487722C0004 ×6, 36C25724P0082 ×6, W912HN22C4005 ×6, W912QR24C0040 ×6)

## NEW (this branch): whole matching set ranked on stored signals, top 50 looked up

| Prompt | Matching | Ranked | Looked up | Past the first 50 by end | Looked-up end dates | Set-aside rows in top 10 | 1-2 recorded offers in top 10 |
|---|---|---|---|---|---|---|---|
| C1 | 926 | 926 | 50 | 48 | 2026-11-30 → 2028-04-02 | 10 | 6 |
| C2 | 881 | 881 | 50 | 48 | 2026-11-30 → 2027-11-19 | 10 | 6 |
| C3 | 926 | 926 | 50 | 48 | 2026-11-30 → 2028-04-02 | 10 | 6 |
| C4 | 926 | 926 | 50 | 48 | 2026-11-30 → 2028-04-02 | 10 | 6 |
| C5 | 315 | 315 | 50 | 46 | 2026-11-30 → 2028-04-02 | 10 | 4 |
| C6 | 238 | 238 | 50 | 40 | 2026-11-30 → 2027-12-07 | 10 | 7 |
| C7 | 296 | 296 | 50 | 46 | 2026-11-30 → 2027-10-31 | 10 | 2 |
| C8 | 926 | 926 | 50 | 48 | 2026-11-30 → 2028-04-02 | 10 | 6 |

Contracts in the top 10 of 6+ of the 8 prompts: **8** (36C24224C0131 ×6, W912PL25CA009 ×6, 36C24924C0092 ×6, 36C26322C0017 ×6, 36C24525C0122 ×6, W912QR26C0003 ×6, 36C26025C0050 ×6, 36C24225C0071 ×6)

## PROJECTION: NEW once offers are stored (recorded per-award counts on the rows that have them, standing in for #2643)

Offer counts present on 359 of 926 rows in this projection.

| Prompt | Matching | Ranked | Looked up | Past the first 50 by end | Looked-up end dates | Set-aside rows in top 10 | 1-2 recorded offers in top 10 |
|---|---|---|---|---|---|---|---|
| C1 | 926 | 926 | 50 | 46 | 2026-11-30 → 2027-10-12 | 10 | 10 |
| C2 | 881 | 881 | 50 | 46 | 2026-11-30 → 2027-10-12 | 10 | 10 |
| C3 | 926 | 926 | 50 | 46 | 2026-11-30 → 2027-10-12 | 10 | 10 |
| C4 | 926 | 926 | 50 | 46 | 2026-11-30 → 2027-10-12 | 10 | 10 |
| C5 | 315 | 315 | 50 | 46 | 2026-11-30 → 2028-04-02 | 10 | 10 |
| C6 | 238 | 238 | 50 | 40 | 2026-11-30 → 2028-04-02 | 10 | 10 |
| C7 | 296 | 296 | 50 | 46 | 2026-11-30 → 2027-12-31 | 10 | 10 |
| C8 | 926 | 926 | 50 | 46 | 2026-11-30 → 2027-10-12 | 10 | 10 |

Contracts in the top 10 of 6+ of the 8 prompts: **8** (36C24924C0092 ×6, 36C24525C0122 ×6, W912QR26C0003 ×6, 36C26025C0050 ×6, 36C24225C0071 ×6, W91QF523C0005 ×6, FA252125C0033 ×6, 36C24626C0032 ×6)

Notes: C1, C3, C4 and C8 carry the same filters, so either path gives them the same candidates; what differs between those four is the answer step (offer counts from the lookups), which this replay does not simulate.
