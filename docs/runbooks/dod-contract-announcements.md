# Department of War daily contract announcements, by email

**What:** the "Contracts for <date>" release (every DoD award of $7.5M or more, published each business day)
stored in Mindy as an independent check on USAspending: contractor, place, amount, contract number, completion
date, how it was competed and how many offers came in, written by the buying command on the day of award.

**Why email:** war.gov's RSS feed lists each day's link, but the announcement pages refuse automated requests from
cloud servers (Akamai "Access Denied"). The email subscription delivers the full text. Nothing scrapes war.gov.

## Pieces

| Piece | Where |
|---|---|
| Parser (one row per paragraph, `parse_status`, unknown stays null) | `src/lib/dod-contracts/parse.ts` |
| Ingest (sender + DKIM check, quarantine, idempotent store) | `src/lib/dod-contracts/ingest.ts` |
| Webhook (Svix-signed, fails closed) | `src/app/api/webhooks/resend-inbound/route.ts` |
| Tables (NOT applied) | `supabase/migrations/20261206_dod_contract_announcements.sql` |
| Rollback | `supabase/rollbacks/20261206_dod_contract_announcements.down.sql` |
| Lookup (read-only; `unavailable` when the table is missing, never an empty list) | `src/lib/dod-contracts/lookup.ts` |
| Archive loader: archived pages (`raw/FY*.jsonl.gz`) parsed by `parse.ts`, CSV only as a fallback; dry run by default; `--go` needs `DOD_ARCHIVE_LOAD_CONFIRM` and Eric's go | `scripts/dod-announcements/load-archive.mts` |

## Setup (Eric: production settings, in this order)

1. **Review and apply the migration** after independent review:
   `npm run migrate -- --go --only 20261206_dod_contract_announcements.sql` (never bare `--go`).
2. **Inbound address in Resend.** Turn on receiving for a domain Mindy controls and pick an address used only
   for this, e.g. `dod-contracts@<inbound domain>`.
3. **Resend webhook** to `https://getmindy.ai/api/webhooks/resend-inbound`, event `email.received` only. Copy its
   signing secret.
4. **Production env vars** (Vercel): `RESEND_INBOUND_WEBHOOK_SECRET` (that secret) and `DOD_ANNOUNCEMENTS_INBOX`
   (the address). Until both are set the route returns 503 and stores nothing. Leave
   `DOD_ANNOUNCEMENT_SENDER_DOMAINS` and `DOD_ANNOUNCEMENT_AUTHSERV_ID` unset during initial verification.
   Deliveries remain quarantined and produce no awards.
5. **Subscribe the address** to contract announcement emails on war.gov (News → Contracts → email updates).
   Confirm the subscription from the Resend inbox if a confirmation email arrives (it will be quarantined: its
   subject is not "Contracts for …"; read it in Resend's dashboard).

## First email: verify before trusting

Keep award ingestion disabled until Resend confirms that the Receiving API's Authentication-Results value comes
from its trusted receiving service and that sender-supplied copies cannot be returned as that service's result.
The observed header value alone is insufficient evidence. Resend's public inbound documentation describes payload
delivery without establishing that provenance. If the receiver cannot confirm it, leave both settings unset.

1. Read the first legitimate message in the Resend dashboard and confirm the expected From domain and receiver's
   service ID against the receiver's guidance. Do not copy inbox addresses or internal header data into a public PR.
2. Only after that confirmation, Eric sets `DOD_ANNOUNCEMENT_SENDER_DOMAINS` and `DOD_ANNOUNCEMENT_AUTHSERV_ID`
   and redelivers the verified message. ARC headers cannot substitute for Authentication-Results.
3. Compare five parsed rows with the message (amount, contract number, completion date, offers). The quarantine
   record remains separate. Retain only an approved, sanitized fixture for future parser tests.

[Resend inbound documentation](https://www.resend.com/features/inbound)

## What the splitter stores (`parser_version` `dod-announcement-v1.1`)

- Email chrome is not stored as award rows: `<style>`/CSS, masthead, "View Online" line, navigation, unsubscribe and
  the sender footer. `body_text` still keeps the whole email. `counts` and `dod_contract_awards` hold awards only.
- A paragraph is kept if it sits between the first and last paragraph that has both a dollar amount and award wording,
  or has award wording anywhere, or has a dollar amount (corrections). An award shape the parser cannot read is still
  stored as `unparsed`, never dropped.
- Section headings (ARMY, NAVY, ...) are matched through zero-width/soft-hyphen padding, decoration (`**ARMY**`,
  `[ARMY]`, `ARMY:`), mixed case, and a heading run into the first paragraph.
- After a parser change, redeliver a stored email: `replaceAwards` replaces that announcement's rows.

## Using it

Match on contract number: `select * from dod_contract_awards where contract_numbers && array['N00024-26-C-4312'];`
Then compare amount, completion date, offers and competition with the USAspending record. A disagreement is a
finding to show (record says X, announcement says Y), never an overwrite of either.

## In the tools

`get_award_detail`: when USAspending has no award for a contract number, `announced_award` carries the announced
award (contractor(s), amount, date, buying command, paragraph text); `award` stays null. `search_past_contracts`: when
the window is inside the Defense publication delay, `announced_awards` lists matching awards, never added to `awards`
totals. Both run inside the tool functions, so hosted MCP, stdio MCP and Ask Mindy chat return the same fields.

## Limits

- History starts the day the subscription starts. Earlier days are not reachable from this source.
- Only awards of $7.5M or more, and only DoD.
- Multiple-award paragraphs give one ceiling for all named firms: never credit it to one firm.
