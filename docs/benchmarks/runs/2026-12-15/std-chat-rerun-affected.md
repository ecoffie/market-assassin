# Standard chat: focused re-run of the affected cases (2026-12-15)

Follows `std-chat-replace-gpt4o.md` (same day). It checks the offline fixes in PR #3487 against only the cases that failed, plus three guards.

## Setup

- **Code:** PR #3487 at `83968bf0394a7aa9bf801cdd1871b05d92e14168`.
- **Build:** a preview deployment of that exact commit, located through GitHub deployment 8567708939 (Vercel status success, `/api/health` 200). Test account only.
- **Cases:** 10 std: cases x 3 runs x 3 arms, all in one invocation with gpt-4o first:
  - the 7 that failed on 2026-12-15: `first-turn-landscaping-army`, `follow-up-why-first`, `follow-up-set-asides`, `greeting`, `what-can-you-do-roofing`, `niche-alpaca-montana`, `map-hvac-texas`;
  - 3 guards: `follow-up-state`, `top-hvac-air-force`, `expiring-va-janitorial`.
- **Checks:** deterministic only, with no judge model.
- **Spend:** $2.56 (cap $6).
- **Runner:** `--no-history`. Raw run files and traces are on the runner's machine under `benchmark-runs/std-chat-rerun-affected-2026-12-15` (manifest, run and summary JSON, traces per arm and case). They are not in git.
- **Arm integrity:** every turn ran on its own arm's planner and answer model: 30/30 per arm, with 0 fallback, 0 ungraded and 0 truncated.

## Results

| Arm | pass^3 | per-run | cost/answer | TTFT p50 / p95 |
|---|---|---|---|---|
| gpt-4o (`standard`, production today) | 10/10 | 30/30 | $0.0747 | 3.6 s / 5.4 s |
| GPT-6 Luna, answer effort medium | 10/10 | 30/30 | $0.0018 | 5.6 s / 15.6 s |
| Claude Haiku 5.5, effort medium | 9/10 | 27/30 | $0.0089 | 7.8 s / 19.5 s |

| Case | gpt-4o | Luna | Haiku | 2026-12-15 (gpt-4o / Luna / Haiku) |
|---|---|---|---|---|
| first-turn-landscaping-army | 3 | 3 | 3 | 3 / 3 / 2 |
| follow-up-why-first | 3 | 3 | 3 | 3 / 0 / 3 |
| follow-up-set-asides | 3 | 3 | 3 (1 n/a) | 1 / 3 / 3 (n/a) |
| follow-up-state | 3 | 3 | 3 | 3 / 3 / 3 |
| greeting | 3 | 3 | 3 | 3 / 3 / 2 |
| what-can-you-do-roofing | 3 | 3 | **0** | 3 / 3 / 2 |
| niche-alpaca-montana | 3 | 3 | 3 | 3 / 3 / 0 |
| map-hvac-texas | 3 | 3 | 3 | 3 / 3 / 2 |
| top-hvac-air-force | 3 | 3 | 3 | 2 / 3 / 3 |
| expiring-va-janitorial | 3 (n/a) | 3 | 3 (n/a) | 3 (n/a) / 3 / 3 (n/a) |

## What it shows

- **Every fix held.**
  - Luna no longer searches again when asked why a result came first.
  - Haiku no longer writes industry codes the user never used.
  - The grader no longer reads a real $0 award row, or a sentence that denies a zero, as "no market".
  - A follow-up may repeat figures from its parent turn's evidence.
- **Haiku `what-can-you-do-roofing`: 2/3 -> 0/3, a regression.** All three answers open with a qualifying question: which states the company works in, and whether it holds a set-aside status. That breaks the first-turn rule (value before qualification). On 2026-12-15 the one failing run was code jargon. The likely cause is the new no-codes line in the system prompt: Haiku now asks about the company where it used to name its codes. This has not been checked offline yet. It happens on Haiku only; gpt-4o and Luna stay 3/3.
- **n/a:** 7 runs. Every undecided figure is a date or amount in Mindy's own rendered header or table past the 200,000-character trace cut. There are 0 in model prose (checked by hand).
- **Latency:** Luna answers correctly and costs about 1/40 of gpt-4o per answer. Its time to first token misses the ceiling set for the replace-gpt4o target (p50 at most 5 s, p95 at most 10 s). The answer step reasons at effort medium before any text streams.

## Verdict against the run's pass mark

| Check | Result |
|---|---|
| The 7 fixed cases at 3/3 on every arm | **not met**: Haiku roofing regressed 2/3 -> 0/3 |
| `follow-up-state` at 3/3 on every arm | met |
| `expiring-va-janitorial` at 3/3 on every arm, n/a in header dates only | met |
| `top-hvac-air-force` no worse than baseline | met (all arms 3/3) |
| Zero truncated, zero fallback | met |

gpt-4o and Luna pass every case. Luna is the quality candidate to replace gpt-4o. Before any production change it still needs:
- a latency answer (a faster answer setting, or a decision on the ceiling);
- the one-shot held-out check.

Production is unchanged and stays on gpt-4o until Eric changes it.
