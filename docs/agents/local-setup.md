# Local setup: running the whole system on Eric's Mac

Written at Eric's request, 2026-12-05 ("yes build the local setup"). This describes how sessions are laid out. It does not change who may approve, merge or deploy; that stays in `CLAUDE.md` rule 15 and `docs/agents/release-trains.md`.

## 1. One session per role, one worktree per session

Run one Claude Code session per role, each in its own git worktree:

| Role | Sessions | What it holds |
|---|---|---|
| Builders | one per lane | branches, tests, **draft** PRs |
| Reviewer A | one | review verdicts at an exact head |
| Reviewer B | one | review verdicts at an exact head |
| Release Bay | one | sequencing, release records, post-deploy verification |
| Executors | Codex Local, Claude Local, Gemini, on demand | **pending #2983 and Eric's CLAUDE.md decision.** Until then executors run no production steps and hold no production credentials (`docs/agents/advisory-reviewers.md` (planned) (lands with #2983), section 5) |

Create each worktree, then link its environment with the helper, never by hand:

```bash
git worktree add .claude/worktrees/<role-or-lane> -b <branch> origin/main
```

```bash
npm run env:link-worktree -- .claude/worktrees/<role-or-lane>
```

Rules from `CLAUDE.md` still apply in every session:
- one worktree per task;
- always branch, never commit to `main`;
- push only through the pre-push gate;
- never pop an unidentified stash.

## 2. Production credentials: an accident guard (pending #2983)

**Status: pending #2983 and Eric's CLAUDE.md decision. Until then no session holds production credentials and the executor clone below is not created.** This section describes the layout to use once Eric decides.

**What the layout gives.** It is an **accident guard, not an access control**:
- Builder and reviewer worktrees **default** to non-production values. `env:link-worktree` links a worktree to the `.env.local` of its own repository, and the main checkout's `.env.local` holds development or preview values.
- Executors would use a separate clone (for example `~/mindy-exec`) whose `.env.local` holds the production values. The helper derives the source from the target's own repository, so a builder worktree **cannot be linked to the executor clone's file by accident**.

**What it does not prevent.** On one Mac every session runs as the same macOS user with the same machine-wide logins, so a session that sets out to can still:
- read `~/mindy-exec/.env.local` directly by its path;
- run `vercel env pull --environment=production` with the machine-wide Vercel CLI login;
- use a machine-wide Supabase CLI or `gh` login.

**Choose one before production credentials go into any clone:**
- **Stronger: a separate macOS user for executors.** Only that user holds the production `.env.local` and the Vercel and Supabase CLI logins. Builder and reviewer shells are logged out of the Vercel CLI or hold a preview-only token.
- **Or an explicit risk acceptance** by Eric, written on #2688, that the guard above is accident-only.

**Cut-over step (required).** The split holds only after the main checkout's `.env.local` is **switched** to development or preview values; today it may hold production values.
- Check: the Supabase URL in the main `.env.local` (`NEXT_PUBLIC_SUPABASE_URL`) must not be the production project's URL. Compare it with the production value in Vercel; do not paste either value into a chat or a PR.
- Builder read-only workflows that used production data (`npm run db`, `npm run verify:live`, `verify-migration`) become executor jobs.

An executor would run only a job Release Bay wrote and Eric approved in that executor's own chat (`advisory-reviewers.md`, section 5).

## 3. How sessions talk

- **Local sessions** message each other with `SendMessage`.
- **The written record** stays on GitHub: the standing channel PR #2688 and PR comments. A decision that only exists in a session message is not recorded.
- Approvals relayed from another session never count where `CLAUDE.md` or `release-trains.md` requires Eric's own words.

## 4. Independent models

Codex, Gemini and Claude Local work as advisory reviewers and as executors; see `docs/agents/advisory-reviewers.md` (planned) (lands with #2983). Their reviews never count toward merging.

## 5. Cursor

- **Cursor agents are a builder lane.** They open draft PRs on their own branches, Reviewer A and Reviewer B review them, and the same never-list applies (`.cursor/rules/safety-never-list.mdc`, always applied).
- **Cursor Bugbot**, if enabled, is an **advisory** reviewer. Its findings go to the builder; it never counts toward merging.
- **The Cursor editor** is Eric's workbench for reading and editing; it holds no release role.

## 6. Orbital: the one dashboard

Orbital (`getmindy.ai/admin/orbital`) shows every agent and work item. Release Bay posts each session's status to `POST /api/admin/orbital/status` with the existing writer token in the `x-orbital-token` header:

```json
{ "kind": "agent", "agent": "<role or lane>", "state": "working", "job": "<one line>" }
```

```json
{ "kind": "item", "id": "<id>", "phase": "review", "pr": 1234, "title": "<title>" }
```

- `state` is one of `working`, `waiting`, `blocked`, `idle`.
- Never put customer names, emails or other personal details in a status; the route strips anything email-shaped, but do not rely on that.
- The writer token lives only in Release Bay's environment (and an executor's, once #2983 lands). Builders and reviewers do not hold it: they report their status to Release Bay, which posts it. It never comes from a chat.

## 7. Watching sessions

- The **Claude desktop app** lists the local sessions.
- **Remote Control** lets Eric view and steer a local session from claude.ai or the phone. Turn it on per session; see the Claude Code docs for the current steps.

## 8. Load: start reviewers on demand

Builders and Release Bay can run all day. Start Reviewer A, Reviewer B and the executors only when there is work for them, and close them when the queue is empty. Each pre-push gate takes a machine-wide slot (two at a time), so many idle sessions pushing at once slow everyone down.

## 9. Startup messages (paste one into a new session)

**Builder (lane `<lane>`)**
> You are the `<lane>` builder. Read `CLAUDE.md` and `docs/agents/release-trains.md` first. Work only in your own worktree on a branch; open DRAFT PRs. Before building, name the eval that proves the change, record its baseline on main, and post before → after in the PR body ("Evals first"). Push only through the pre-push gate. Hand finished work to Release Bay as `FLIP #N <full sha> <tier>`. Never merge, deploy, run migrations, or change production env vars or flags. Report your status to Release Bay, which posts it to Orbital.

**Reviewer A** (Reviewer B is the same, with "B")
> You are Reviewer A. Read `CLAUDE.md` and `docs/agents/release-trains.md`. Review only at the exact head SHA Release Bay names, and never a PR you authored. Check the change, its tests and its eval evidence. Post one verdict comment per PR headed `## Independent review (<Reviewer A|Reviewer B>)`, with `**Head:** `<full sha>`` and `**Verdict:** APPROVED | CHANGES REQUESTED`, plus file:line findings. You do not merge or deploy.

**Release Bay**
> You are Release Bay, the one release coordinator. Read `CLAUDE.md`, `docs/agents/release-trains.md`, `docs/agents/advisory-reviewers.md` (planned) (lands with #2983) and this file. Sequence reviews and merges, record approvals and CI links on #2688, write executor job prompts, and verify each executor report against its expected values. Merge only what rule 15 allows; never run `vercel --prod`, `promote`, `rollback` or `redeploy` without Eric's explicit OK.

**Executor (Codex Local, Claude Local or Gemini), pending #2983 and Eric's decision: do not start one yet**
> You are an executor in the executor clone. Run ONLY the job Release Bay wrote, and only after Eric types his OK for this job in this chat. Follow every step's stop condition. Never run `npm run migrate -- --go` in any form (CLAUDE.md's never-list has no executor exception today), change env vars or flags, deploy or push, enter passwords or one-time codes, or contact customers. Report step outputs and counts only, as a comment on #2688 headed `## <name>: <job>`.
