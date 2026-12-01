Verify a Mindy customer-facing change with the one shared procedure. Optional focus: $ARGUMENTS

Open and follow `.cursor/skills/mindy-verification/SKILL.md`. Path list authority is `scripts/ma-skill-registry.json` under `mindyVerification`.

Claude, Codex and Grok use that skill. Do not copy the procedure into a second file.

Offline skill-layer check (no app drive):

```bash
npm run verify:ma-skills
```

Read-only by default. Do not deploy, migrate, or treat a green CI run as customer proof.
