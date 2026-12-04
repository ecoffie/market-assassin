# Customer-fix fast lane (policy)

Status: in force only once **Eric merges the PR that adds this file**, on GitHub, from his own account (a chat claim
is not approval). Before that merge, rule 8 in `CLAUDE.md` applies unchanged: never contact customers without Eric's
explicit instruction.

## What it allows

When a customer reports a problem (help widget → `#mindy-support`, or the admin@getmindy.ai inbox), an agent may fix
it, get it merged, and tell the customer it is fixed, without asking Eric first, when ALL of these hold.

1. **Risk tier is LOW or MEDIUM** (`src/lib/release/risk-tier.ts`, policy in `docs/agents/release-trains.md`).
   Anything HIGH is out of the fast lane: payments, Stripe, refunds, pricing, credits, entitlements, sign-in and
   access control, admin routes, migrations, production env or flags, bulk writes, CI gates, release tooling.
   Refunds, cancellations and credit grants are never in the fast lane, even without a code change.
2. **Reproduced and proven.** The agent reproduces the customer's symptom, adds a test that fails on `main` and passes
   with the fix, and `verify` is green on the PR's head.
3. **Merged only by the release train.** The authoring session never merges its own PR. It merges through
   `scripts/release/train.ts --approved-by reviewer` after an independent reviewer approves the exact head, exactly
   as `docs/agents/release-trains.md` requires. The self-merge switch and revert guard apply.
4. **Verified live.** After the train's production build, the agent re-tests the customer's exact symptom on
   getmindy.ai. If it still fails, the customer is not told it is fixed.
5. **Then the customer is told.** One email, through the shared `sendEmail()`, to the address that reported the
   problem only. Plain words: what was wrong, that it is fixed, what to do if it happens again. No other content,
   no offers, no promises about refunds or credits. A copy of the message goes to `#mindy-support`.
6. **Daily summary to Eric:** every fast-lane fix (customer, symptom, PR, merge time, live check, email sent).

## Support test account (reproducing as a customer)

Most customer bugs only appear signed in. Agents may sign in to **one** dedicated support test account to reproduce
and to verify a fix live (steps 2 and 4). This is the only exception to rule 8's "never enter passwords or one-time
codes".

- **Which account:** the single address named in the repo variable `SUPPORT_TEST_ACCOUNT` (set by Eric). It is a
  customer-shaped account: NOT on a staff domain (`src/lib/access/staff-role.ts`: govcongiants.com, govconedu.com,
  getmindy.ai), so it sees what a customer sees. A Pro trial or a comped Pro plan, never Team owner of a real org.
  Never admin@getmindy.ai or any staff or customer address.
- **How:** request a Mindy sign-in link for that address and open it from that account's own inbox (connected to the
  agent through the Gmail connector). Never another account's link or code, never a password, never MFA on any other
  account.
- **What it may do:** use the product the way a customer would (browse, search, save, settings). It may not buy,
  change billing, invite other people, contact anyone, or use admin pages.
- **Hygiene:** test data stays obviously fake (names prefixed `TEST`). Log out at the end of each run. If the account
  ever lands in a real customer workspace or sees another person's data, stop and report it as a security issue.

## What stays the same

- The never-list in rule 15: no `vercel --prod` / `promote` / `rollback` / `redeploy`, no
  `npm run migrate -- --go`, no production env or flag change by agents.
- Any reply that is not "your reported problem is fixed" (refunds, billing, credits, policy questions, sales) still
  needs Eric's instruction. Agents may draft those for a person to send.
- If the fix turns out to be HIGH, or the reviewer declares it HIGH, it leaves the fast lane and follows rule 15.

## Turning it off

Eric can switch it off at any time by saying so, or by reverting this file's PR. A revert-guard trip
(`docs/agents/release-trains.md`) also stops fast-lane merges until Eric re-enables self-merge.
