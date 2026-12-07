# Follow-on candidate search: finish oversized pools (#3160)

Base `6f6a3df9` (PR #3152 head). Public USAspending API v2, read-only, replayed with
`scripts/incumbent-eval/replay-followon-matcher.mts` (same 109 hand labels, same cached responses for both runs).

Change: when a query is still `hasNext` after page 3, ask `spending_by_award_count` for its exact size, read the
remaining pages in parallel if the lookup stays within `MAX_SEARCH_REQUESTS` (24), and rank only if the distinct rows
add up to the count. Otherwise the lookup stays `incomplete` (never ranked). Pages 1-3 and the matcher are untouched.
Paging deeper gives the same pool as date windows at fewer requests, so no date slicing.

| 109 labels | three-page guard (`--search-budget 0`, = 6f6a3df9) | complete search (24 requests) |
|---|---|---|
| old matcher `08a20d7be`: incomplete | 37 | 18 |
| old: kept right / false kept | 25 / 2 | 33 / 2 |
| old: lost right / false lost / unknown | 22 / 1 / 22 | 27 / 3 / 26 |
| new matcher: incomplete | 37 | 18 |
| new: kept right / false kept | 33 / 1 | 41 / 1 |
| new: lost right / false lost / unknown | 22 / 1 / 15 | 27 / 3 / 19 |
| new: exact PIID | 47 | 60 |

The 72 cases that were already complete are byte-identical before and after. Of the 19 newly completed cases the new
matcher gets 8 KEPT right, 5 LOST right, 4 abstain, and 2 false lost (`75H71119C00001`, `HE125419C1006`: a different
PIID of the labelled follow-on; matcher follow-up, not caused by the search change).

The remaining 18 incomplete pools are the big ones (for example DLA NAICS 64,556 contracts, GSA PSC ~99,000): they
need more than 24 requests and stay incomplete by design.
