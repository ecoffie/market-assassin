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

Use the existing regression test account with the browser-verification harness in `/verify-mindy`.
Run signed-in reproduction and verification only on a preview or local environment. Signed-in verification
never writes production data or changes production authentication.

- **Which account:** Eric designates the existing customer-level regression account in `SUPPORT_TEST_ACCOUNT`.
  The account has no staff role or ownership of a real team. Never echo the configured address.
- **Preflight every run:** verify the configured account appears in `INTERNAL_TEST_EMAILS`
  (`src/lib/mindy/campaign-exclusions.ts`). Stop if the address is absent or the exclusion cannot be verified.
- **Provisioning:** Eric alone provisions the account and its plan. Agents never create the account, change or comp
  its plan, or grant credits.
- **How:** request a Mindy sign-in link for the designated account and open it from that account's own inbox through
  the Gmail connector. Open it only in the verification browser. Never copy, paste, log, or forward it.
  Treat a leaked link as a security incident. Stop, notify Eric, and have the account owner sign out all sessions.
- **Public text and logs:** keep the account address out of public PRs, issues and Orbital text. Refer to it in run
  logs as “support test account.”
- **What it may do:** exercise the affected behavior in the preview or local test environment. It may not buy,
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
