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

## Setup (Eric: production settings, in this order)

1. **Review and apply the migration** after independent review:
   `npm run migrate -- --go --only 20261206_dod_contract_announcements.sql` (never bare `--go`).
2. **Inbound address in Resend.** Turn on receiving for a domain Mindy controls and pick an address used only
   for this, e.g. `dod-contracts@<inbound domain>`.
3. **Resend webhook** to `https://getmindy.ai/api/webhooks/resend-inbound`, event `email.received` only. Copy its
   signing secret.
4. **Production env vars** (Vercel): `RESEND_INBOUND_WEBHOOK_SECRET` (that secret) and `DOD_ANNOUNCEMENTS_INBOX`
   (the address). Until both are set the route returns 503 and stores nothing. Leave
   `DOD_ANNOUNCEMENT_SENDER_DOMAINS` unset until step 6.
5. **Subscribe the address** to contract announcement emails on war.gov (News → Contracts → email updates).
   Confirm the subscription from the Resend inbox if a confirmation email arrives (it will be quarantined: its
   subject is not "Contracts for …"; read it in Resend's dashboard).

## First email: verify before trusting

The parser and sender check were built from the published style, not from a received email. On the first one:

1. `select status, quarantine_reason, from_address, paragraphs_total, paragraphs_parsed, paragraphs_partial, paragraphs_unparsed from dod_contract_announcements order by received_at desc limit 1;`
2. If quarantined for the sender or DKIM: read the real From domain and `Authentication-Results` header in Resend,
   set `DOD_ANNOUNCEMENT_SENDER_DOMAINS` to the real sending domain, and re-deliver the webhook from Resend.
3. Compare 5 parsed rows with the email text by hand (amount, contract number, completion date, offers).
4. Save the email text as `src/lib/dod-contracts/__fixtures__/` (planned) and replace the synthetic fixtures in
   `parse.unit.test.ts` with it. Then bump `PARSER_VERSION` for any rule change.

Healthy: every business day one accepted row, `paragraphs_unparsed` small (footers), no quarantined rows except
non-announcement mail.

## Using it

Match on contract number: `select * from dod_contract_awards where contract_numbers && array['N00024-26-C-4312'];`
Then compare amount, completion date, offers and competition with the USAspending record. A disagreement is a
finding to show (record says X, announcement says Y), never an overwrite of either.

## Limits

- History starts the day the subscription starts. Earlier days are not reachable from this source.
- Only awards of $7.5M or more, and only DoD.
- Multiple-award paragraphs give one ceiling for all named firms: never credit it to one firm.
