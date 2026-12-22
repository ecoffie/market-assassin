# The lighter pre-push gate

Decided by Eric on 2026-12-05 ("go on the lighter gate"). Release tooling, so tier HIGH. The hook is `.githooks/pre-push`; its checkout-selection internals are in `docs/agents/release-and-worktrees.md`.

## Why

Measured on origin/main with 4 vCPU, timing each step:

| Step | Wall time |
|---|---|
| tsc --noEmit (tsconfig already has `incremental: true`) | 71 s in a new worktree, 8 s warm |
| full unit suite (`vitest run`, 1,885 test files) | **472 s**, about 97% of the gate |
| 28 static audits | about 12 s together |
| warn-only steps (offline) | under 1 s |

CI `verify` (`.github/workflows/decision-chain.yml`) runs tsc and the full unit suite on every push and pull request. It is a **required status check on main**: ruleset "main" requires `verify` from GitHub Actions and also blocks deletion and non-fast-forward. Running the whole suite locally as well cost about 8 minutes per push and bought little.

## What runs now

| Step | Blocks | Cached |
|---|---|---|
| hooksPath, checkout-selection and gate-slot checks (unchanged) | yes | never |
| **proof** (`scripts/pre-push-proof.sh`), first: see below | yes | **never** |
| **0d secret/PII scan** of the lines this branch adds (`scripts/audit-pushed-secrets.mjs`), with its self-test | yes | **never** |
| tsc (incremental, unchanged) | yes | through `tsconfig.tsbuildinfo` |
| every static audit (unchanged, all 28) | yes | no (12 s together) |
| **unit tests, changed scope** (below) | yes | PASS cached by content hash |
| warn-only steps (unchanged) | no | no |

About 15 of the audits run only here and not in CI, which is why every audit stays local.

### Proof (`scripts/pre-push-proof.sh`)

The first check, and the same script as the GitHub check `pre-push-proof`. No waiver.

It asks for proof when the commits being pushed change something a customer sees: pages, components, the APIs they call and what those import, and the scheduled jobs that email customers with their alert, briefing, saved-search and offer code. For an email, the screenshot is the email the test account received. Staff alerts, webhooks, tests, docs, deletions and tags need none.

1. Commit. On a new branch, first push an empty commit and open the draft PR, so there is a PR body.
2. Deploy that commit to a preview: `vercel deploy`, never `--prod`.
3. Sign in with a test account, look at the screen, upload the screenshot to the PR and put this in the PR body:

   ```text
   sha: <full 40-character HEAD sha>
   preview: <the preview link>
   account: <which test account; never a customer email>
   screenshot: <the uploaded image link>
   ```

   inside a fenced block that opens with three backticks and `screen-proof`.
4. `node scripts/prepush-screen-proof.mjs --from-pr <PR number>` copies it into `proof/screen.txt` and `proof/screen.png` (git-ignored). Push.

GitHub runs `main`'s copy of the script, so a branch cannot loosen it, and re-runs when the PR body is edited. A new commit needs new proof.
Findings go to issue #3637, where `finding-check` runs `scripts/finding-rules.sh` on every comment: a cause needs `file:`, a date needs `query:`, an absence needs `search:`, on the same line. A `finding.md` in the checkout is checked by the push too.

### Changed-scope tests (`scripts/prepush-scope.mjs`)

The scope is the PR's own diff: `git diff <merge-base with origin/main> HEAD`, plus uncommitted tracked edits. Merging main does not widen it. The selected tests are the union of:

1. `vitest related` on the changed source files (the import graph);
2. **source-text tests** that name a changed file. About a third of the suite (668 files) reads source with `readFileSync`, which the import graph cannot see. A test counts as naming a file when it contains the file's repo path, its path under `src/`, its last two path segments, or a distinctive basename (generic names such as `route` or `index` do not count on their own);
3. tests in the same directory as a changed file;
4. changed test files.

The **full suite** runs instead when:
- `GATE_FULL=1` is set;
- origin/main or the merge base is unknown (shallow clone);
- `package.json`, the lockfile, a vitest or ts config, `src/test/`, `tests/setup/`, `.githooks/`, or the gate scripts changed;
- a source file outside tests and docs was **deleted** (nothing imports it any more, so the import graph cannot say what broke);
- `GATE_BASE_REF` is set outside the replay eval;
- more than 300 files changed;
- scope selection itself fails.

A push that changes no source or test file runs no unit test. Its audits, tsc and the secret scan still run.

### Result cache (`scripts/gate-cache.mjs`)

A unit-test PASS is stored under a sha256 of:
- the step name;
- the **HEAD tree hash**, which covers every tracked file including the lockfile and config;
- the Node version;
- the scope list.

The key is never time-based. Nothing is cached when `GATE_FULL=1` is set, or when the working tree differs from HEAD (tracked edits or untracked files), because the gate tests the working tree. The store is this checkout's own git directory (`<git-dir>/gate-cache`, newest 200 entries). It is never shared between checkouts or machines. Any cache error means "run the step", never a pass.

A cache hit therefore needs an identical tree: a re-push, an amended message, or a push to a second remote. A "merged main, PR files unchanged" push changes the tree, so it misses the cache and runs only the PR's scoped tests.

**Never served from cache:** the secret/PII scan, every self-test, the hooksPath/checkout checks, and any `GATE_FULL=1` run.

### Secret/PII scan (`scripts/audit-pushed-secrets.mjs`)

A push is blocked when an added line or file holds any of these:
- **credentials:** live Stripe keys, webhook secrets, JWTs, AWS/Google/GitHub/Slack/OpenAI/Anthropic keys, Slack webhooks, private keys, or a database URL with a password;
- **secret files:** an added `.env*` file (except `.env.example`, `.sample`, `.template`), `*.pem`, `*.p12`, `*.key` or `id_rsa`-style keys;
- **customer email:** an email address outside the allowlist.

Allowed emails are our own domains, example/test/invalid domains, obvious placeholders (`acme.*`, `a.com`), `.gov`/`.mil` and noreply addresses. The email rule skips test files: in a week of main, all 269 email hits there were deliberate placeholder people. It still applies to `__fixtures__/`, where scraped pages can hold real addresses (0 hits there that week). The credential rules apply everywhere.

Renames and copies are scanned as a delete plus an add (`--no-renames`). A file renamed to `.env.local`, or renamed and edited to add a key, is never skipped.

A reviewed false positive carries `secret-scan: allow` on its line, visible in the diff. Over that same week of main the credential rules found 7 hits, all deliberately fake keys in one redaction test. An unknown merge base fails CLOSED.

## Replay-eval mode

`GATE_BASE_REF` points the scope and the scan at a synthetic base, but only together with `GATE_REPLAY_EVAL=1`, which the gate's own eval sets. It never applies to a real push:
- set alone, the scope selector runs the full suite and the secret scan refuses to run;
- with `GATE_REPLAY_EVAL=1`, the hook's first block (0a) refuses any push that is not to the eval's dummy `example.invalid` remote.

`tests/unit/prepush-replay-guard.test.ts` pins this.

## Escape hatch

`GATE_FULL=1 git push` runs the full unit suite, exactly as the gate did before. `--no-verify` stays banned for agents (CLAUDE.md). Nobody's `core.hooksPath` changes: the hook is the tracked file each checkout already runs.

## What can slip to CI, and why that is acceptable

- A test broken through a path the selector cannot see: not on the import graph, not naming the file, not in its directory. CI `verify` runs the full suite on every push, and nothing merges without it, so the cost is a red CI run about 15 minutes later, not a broken main.
- Cross-PR interactions after a merge are caught only by CI, today and before. The ruleset's `strict_required_status_checks_policy` is false (a PR need not be up to date with main to merge). Turning it on is Eric's separate decision.

## Eval

The PR that introduced this records:
- before and after wall times on five replayed pushes;
- one seeded violation per blocking class, each shown to still block.
