---
name: mindy-verification
description: Unified read-only verification for Mindy across Ask Mindy, App/Map, Data Core, and Design/Output using existing scripts, acceptance harnesses, and production proof procedures.
disable-model-invocation: true
---

# Mindy verification

Run customer-behavior verification with existing harnesses. Do not create new audit surfaces when these already exist.
Path authority lives in `scripts/ma-skill-registry.json` under `mindyVerification`.

Claude, Codex and Grok enter through `/verify-mindy` (`.claude/commands/verify-mindy.md`). This file is the only procedure. Do not copy it into another command, skill or agent note.

## Scope and safety

1. This skill verifies behavior. It does not ship, deploy, migrate, backfill, or mutate production data.
2. Default mode is read-only and non-destructive: GET/HEAD checks, read-only scripts, local/preview harnesses.
3. Preserve release authority and production safety rules. Never run `vercel --prod`, `npm run deploy`, `npm run migrate -- --go`, or any bulk writer from this skill.
4. Verify customer outcomes, not only CI. "Green tests" without behavior evidence is unverified.
5. Keep procedures model-independent: prefer deterministic script checks and fixture grading over model-judge opinions.

## Workstreams

Run the relevant stream(s); do not run a full app audit unless explicitly requested.

### 1) Ask Mindy (intelligence, research, reports, confirmed actions)

Use the existing Ask Mindy regression harness and grading flow:

```bash
npx tsx scripts/ask-mindy-baseline.mts --host <preview-or-local> --email <test-email> --out /tmp/ask-mindy/<label>
npx tsx scripts/ask-mindy-baseline.mts --set competition --host <preview-or-local> --email <test-email> --profile-trade <trade> --out /tmp/ask-mindy/<label>-competition
npx tsx scripts/ask-mindy-baseline.mts --compare /tmp/ask-mindy/<before> /tmp/ask-mindy/<after> --md /tmp/ask-mindy/table.md
```

Rules:
- Use a test account only; never customer auth.
- Use preview/local with trace events on; production trace is intentionally off.
- Treat any regression in compare output as a release blocker.
- Keep model judge optional (`--judge`) and non-authoritative; deterministic grader output is primary.

Primary references: `.claude/skills/verify-ask-mindy/SKILL.md`, `scripts/ask-mindy-baseline.mts`.

### 2) Mindy App / Opportunity Map (search, filters, navigation, customer functionality)

Use the existing map contract and acceptance harnesses:

```bash
# Contract/unit/browser mix for map behavior
node scripts/verify-filter-contract.mjs
node scripts/journey-authenticated.mjs
node scripts/journey-anonymous.mjs
node scripts/journey-mobile.mjs
npx tsx scripts/acceptance/map-consistency.mts <host>

# Regression checks for account/navigation chrome and serving build stamp
node scripts/verify-maps-account.mjs --live --expect-sha <sha>
```

For targeted UI symptom verification (without inventing new tooling):

```bash
npx tsx scripts/browser-verify.mjs --url <route> --contains "<text>" --selector "<css>" --min-count 1
```

A signed-in `/app` panel that stops on the sign-in screen is unverified. Do not treat that as a pass.

Primary references: `.cursor/skills/map-contract-verify/SKILL.md`, `scripts/acceptance/map-consistency.mts`, `scripts/verify-maps-account.mjs`.

### 3) Data Core (accuracy, freshness, completeness, ingestion outcomes)

Run existing integrity and oracle gates:

```bash
node scripts/data-integrity-gates.mjs
npm run verify:oracles
node scripts/daily-acquisition-scorecard.mjs --out-dir /tmp/acquisition-scorecard
npm run verify:live -- /api/<route> --min-rows 1
npm run db -- <table> --count
```

Rules:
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
