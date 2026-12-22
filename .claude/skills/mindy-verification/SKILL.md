---
name: mindy-verification
description: Use whenever you change, fix, review or ship anything a Mindy customer sees (Ask Mindy answers, the app or Opportunity Map, Data Core numbers, reports and other output), and after a merge to prove the customer outcome on the live product. Read-only; reuses the existing scripts and harnesses. A merged PR with green CI is not proof that the customer problem is solved.
---

# Mindy verification

Run customer-behavior verification with existing harnesses. Do not create new audit surfaces when these already exist.
Path authority lives in `scripts/ma-skill-registry.json` under `mindyVerification`.

This file is the only procedure (`.claude/skills/mindy-verification/SKILL.md`; `.cursor/skills/mindy-verification` is a symlink to it, so Cursor discovers the same file). `/verify-mindy` (`.claude/commands/verify-mindy.md`) is the Claude Code command, and it only opens this file. Cursor, Codex and Grok read this file directly. Do not add another wrapper, and do not copy the procedure into a second file.

## Scope and safety

1. This skill verifies behavior. It does not ship, deploy, migrate, backfill, or mutate production data.
2. Default mode is read-only and non-destructive: GET/HEAD checks, read-only scripts, local/preview harnesses.
3. Preserve release authority and production safety rules. Never run `vercel --prod`, `npm run deploy`, `npm run migrate -- --go`, or any bulk writer from this skill.
4. Verify customer outcomes, not only CI. "Green tests" without behavior evidence is unverified.
5. Keep procedures model-independent: prefer deterministic script checks and fixture grading over model-judge opinions.
6. A claim drawn from a solicitation or notice (a quoted requirement, a compliance item), in any workstream, is checked with Notice Verify (`docs/benchmarks/notice-verify/README.md`): a quote that is not in the source fails.

## Workstreams

Run the relevant stream(s); do not run a full app audit unless explicitly requested.

### 1) Ask Mindy (intelligence, research, reports, confirmed actions)

Use the existing Ask Mindy regression harness and grading flow:

```bash
# MI_AUTH_TOKEN must already be set. Without --email and a token the script exits 2.
npx tsx scripts/ask-mindy-baseline.mts --host http://127.0.0.1:3000 --email <regression-account-email> --out /tmp/ask-mindy/<label>
npx tsx scripts/ask-mindy-baseline.mts --set competition --host http://127.0.0.1:3000 --email <regression-account-email> --profile-trade <trade> --out /tmp/ask-mindy/<label>-competition
npx tsx scripts/ask-mindy-baseline.mts --compare /tmp/ask-mindy/<before> /tmp/ask-mindy/<after> --md /tmp/ask-mindy/table.md
```

Rules:
- `scripts/ask-mindy-baseline.mts` requires `--email` and `--token` or `MI_AUTH_TOKEN`. Either gap exits 2.
- Mint the token with the existing provisioner: `npx tsx scripts/provision-regression-account.ts --mint-token`. It writes a mode-0600 temp file and does not print the token. Put that value in `MI_AUTH_TOKEN`. Do not pass the token on a shared command line, and do not write the token, the email, or a password into the repo, a PR, or a log.
- Follow `.claude/skills/verify-ask-mindy/SKILL.md`. Do not add a second auth system.
- Use a test account only.
- These examples pass `--host` because the harness defaults to production `getmindy.ai` when `--host` is omitted. Point it at a preview or local host.
- Trace events are for preview or local. Production ignores `ASK_MINDY_TRACE_EVENTS`.
- `--compare` exits 1 on a regression. That blocks release.
- `--judge` is optional and non-authoritative. The deterministic grader is the result.

Primary references: `.claude/skills/verify-ask-mindy/SKILL.md`, `scripts/ask-mindy-baseline.mts`, `scripts/provision-regression-account.ts`.

### 2) Mindy App / Opportunity Map (search, filters, navigation, customer functionality)

Use the existing map contract and acceptance harnesses:

```bash
# --base and the map-consistency URL are explicit. Both default to production getmindy.ai when omitted.
node scripts/verify-filter-contract.mjs --base http://127.0.0.1:3000
node scripts/journey-authenticated.mjs
node scripts/journey-anonymous.mjs
node scripts/journey-mobile.mjs
npx tsx scripts/acceptance/map-consistency.mts http://127.0.0.1:3000

# --host is a hostname and the script always uses https. Omitting it targets getmindy.ai.
node scripts/verify-maps-account.mjs --live --host <preview-host> --expect-sha <sha>
```

The journey scripts default `JOURNEY_BASE` to `http://localhost:3000`. `scripts/journey-authenticated.mjs` writes a dummy `journey@example.com` localStorage payload. That run does not prove a signed-in `/app` session.

For a targeted UI check, pass `--base`. It defaults to `https://getmindy.ai`:

```bash
npx tsx scripts/browser-verify.mjs --base http://127.0.0.1:3000 --url <route> --contains "<text>" --selector "<css>" --min-count 1
```

`--seed-auth` injects an MI token for `ASK_MINDY_REGRESSION_EMAIL` or `CLICKTHROUGH_EMAIL`. On a gated `/app` route, a rendered sign-in screen is `UNVERIFIED` (exit 1), never PASS.

Issue #2899 is open and owned by local Codex. Checked 2026-12-01: it is an issue, not a pull request, and no pull request carries the signed-in harness. Codex's latest recorded preview run stayed `UNVERIFIED` because the session did not survive reload. This skill does not change `scripts/browser-verify.mjs` and does not copy that harness. The signed-in procedure stays on #2899.

Primary references: `.cursor/skills/map-contract-verify/SKILL.md`, `scripts/acceptance/map-consistency.mts`, `scripts/verify-maps-account.mjs`.

### 3) Data Core (accuracy, freshness, completeness, ingestion outcomes)

Run existing integrity and oracle gates:

```bash
node scripts/data-integrity-gates.mjs
npm run verify:oracles
node scripts/daily-acquisition-scorecard.mjs --out-dir /tmp/acquisition-scorecard
npm run verify:live -- /api/<route> --host <preview-host> --min-rows 1
npm run db -- <table> --count
```

Rules:
- `--host` on `verify:live` is a hostname. The script always uses `https://`. Omitting it targets `getmindy.ai`.
- Unknown is not zero; unmeasured is not pass.
- Separate "source stale" from "our ingest broken" per existing scripts.
- Prefer route+DB evidence over narrative claims.

Primary references: `docs/agents/data-integrity.md`, `scripts/data-integrity-gates.mjs`, `scripts/verify-oracles.mjs`, `scripts/daily-acquisition-scorecard.mjs`.

### 4) Design & Output (report rendering, PDF download, responsive layouts, visual quality)

Use existing output and viewport acceptance scripts:

```bash
node scripts/acceptance/map-report-pane.mjs --pdf <fixture.pdf> [--base <host>]
node scripts/acceptance/ask-mindy-viewports.mjs [--base <host>]
npx tsx --env-file=.env.local scripts/acceptance/poteto-market-report-presentation.mts
npx tsx scripts/documents/render-fixture.ts [outDir]
```

Rules:
- Verify real rendered behavior (scrolling, export, filename/content, responsive reachability).
- For PDF/DOCX generation, verify output bytes and non-degraded render paths.

## Production proof procedure (read-only)

After a change is already deployed by authorized flow, prove behavior is live:

```bash
npm run verify:live -- /route-or-api
npx tsx scripts/release/prod-check.ts <pr-number>
```

Follow `docs/agents/verification.md` and `.claude/commands/verify-prod.md` for surface-to-evidence mapping.

## Pass/fail rubric

- Pass: behavior check(s) for the touched workstream succeed with concrete evidence.
- Fail: any deterministic regression, mismatch, or failed route/render assertion.
- Unverified: auth-gated/manual steps not exercised; report explicitly as unverified, never as pass.

## Anti-patterns

- Running only CI/unit tests and claiming customer behavior is verified
- Creating a second browser/test framework when existing harnesses cover the symptom
- Treating `200` with empty data as pass on data surfaces
- Making production writes while "verifying"
