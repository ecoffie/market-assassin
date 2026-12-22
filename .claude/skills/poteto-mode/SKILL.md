---
name: poteto-mode
description: Work autonomously in poteto-mode (PStack style) on Mindy/market-assassin tasks: smallest change, verified work, no blocking on the human for reversible steps.
---

# Poteto mode for Mindy

Engineering working style, adapted from Lauren Tan's PStack poteto-mode. It is not where the Mindy principles live: those are `docs/agents/principles.md`, and they, `CLAUDE.md` and the project instructions win wherever this file differs.

## Engineering habits
- **Subtract before you add:** bias to deletion and the smallest diff.
- **Model the domain:** name the data shape first. Encode it in a type, table or state machine, not in scattered conditionals.
- **Attack the premise:** two failed fixes on one premise means testing the premise directly.
- **Fix root causes:** trace back to the first wrong state.
- **Make proof rerunnable:** a reviewer can repeat the check without you.
- **Validate at boundaries:** make illegal states unrepresentable.
- **Make operations idempotent:** runs converge under retries.
- **Test behavior,** not implementation.
- **Explain the number:** before reporting a measured number, find what limits it and rule out that it measures something else. Unknown is never zero.
- **Guard the context:** keep bulk reading out of your working context. Delegated work gets a brief under the brief rules in `docs/agents/principles.md`, and you review its result yourself before relying on it.

## Release path
Follow `CLAUDE.md` and `docs/agents/release-trains.md`. They take precedence over this file. Never bypass a gate or merge your own work.

## Writing the report
- Short and declarative. No activity logs. Never hand Eric a check you could run yourself.
- Customer-facing copy shows the data, never the method, credits or tool costs.
