# Public company lookup API

`GET /api/public/company-lookup` finds companies in Mindy's stored SAM.gov copy (`sam_entities`). It never calls
SAM.gov, so it never spends a SAM.gov key. Code: `src/app/api/public/company-lookup/route.ts`,
`src/lib/sam/public-company-lookup.ts`, and the stored-copy searches in `src/lib/sam/entity-local-fallback.ts`.

## Request

Send exactly one of `cage` (5 characters), `uei` (12 characters) or `name` (2 to 120 characters). Optional: `state`
(two letters, matches the physical address) and `limit` (1 to 25, default 10).

## Answer

| HTTP | `status` | Meaning | Shared cache |
|---|---|---|---|
| 200 | `found` | `companies` holds the matches; `truncated: true` and `message` when more match than the limit | 1 day |
| 200 | `not_found` | The stored copy was read and has no match. A recent registration may not be in it yet | 5 minutes |
| 400 | none (`error`) | Bad input; nothing was looked up | never |
| 429 | none (`error`) | Over the limit; see `Retry-After` | never |
| 503 | `unavailable` | The lookup could not run. Never read this as "not registered" | never |

Each company: `uei`, `cage`, `name`, `dba`, `city`, `state`, `country`, `status`, `expires`, `naics` (primary first),
`certifications`, `as_of`. No contact names, phone numbers or emails.

- `status` is worked out from the expiry date (`deriveRegistrationStatus`): `Active`, `Expired` or `Unknown`.
- `certifications` lists only what the copy supports. Missing means unknown, never "no". `sba_certified: true` marks
  an SBA certification listed in SAM.gov; without it, the entry can be the company's own statement (WOSB, SDVOSB,
  VOSB, and WOSB can also mean woman-owned without the small-business part). An SBA program with no SAM.gov record
  behind it is left out. `expires` appears when SAM.gov gives a last day.
- `as_of` is the date of the SAM.gov data: the monthly file's date, or the day Mindy's daily sync refreshed the row. `null`
  means the row does not record which file it came from. Known limit: the daily sync can reuse a SAM.gov answer up to
  30 days old and stamps the row with today's date, so a small share of refreshed rows (63 of 8,361 measured
  2026-12-24) carry a date later than their data. Fixing that means changing the sync, not this route.
- Names match whole words, so "McDonalds" does not find "MCDONALD'S". Order: exact names first (ignoring case, punctuation and endings such as LLC), then active registrations.

## Limits

| Caller | Limit per minute |
|---|---|
| Anyone | 30 per IP address, 120 for all such callers together |
| A site sending `x-company-lookup-key` equal to `COMPANY_LOOKUP_KEY` | 300 for all keyed callers together, 30 per `x-visitor-id` |

A site that calls from its server should send the key, plus an opaque id for each visitor in `x-visitor-id` (for example
a hash of the visitor's address, never the address itself). Without the key, `x-visitor-id` is ignored and all the
site's visitors share its server's address. Answers served from the shared cache do not count.

A name search is a full scan of the table. Names matching more than 200 companies need a second scan.
