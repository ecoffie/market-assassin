# Standard chat: replace gpt-4o, comparison run (2026-12-15)

Standard (non-research) Ask Mindy chat. Three arms in one invocation on one preview build, test account, 18 train
cases (`std:` set, held-out cases excluded, `action-open-pursuits` excluded: in-app actions are off on previews),
3 runs each. Deterministic checks only (tool order; figures, contacts and dates against tool results; no internal
names; unknown never shown as zero). Run on Eric's Mac Studio, 2026-12-15 08:40-09:01 UTC.

- Preview build: commit `0d7cede83` (PR #3483), redeployed after the Preview `ANTHROPIC_API_KEY` scope fix.
- Runner: PR #3483 (ungrades any turn that ran another model than its arm). Smoke check before the run: both
  cheap arms ran their own models for planner and answer, no fallback, no truncation.
- Arms: `standard` = gpt-4o plans and answers (production today); `haiku-5.5-medium` = Claude Haiku 5.5, effort
  medium (a forced planner call runs without effort); `luna-medium` = GPT-6 Luna, planner reasoning none, answer
  reasoning medium with 16,000 tokens of headroom.

## Summary

| Arm | pass^3 | per-run | blockers pass^3 | cost total | cost / answer | TTFT p50 / p95 (per run) | truncated | fallbacks | ungraded |
|---|---|---|---|---|---|---|---|---|---|
| standard (gpt-4o) | 16/18 | 51/54 | 15/17 | $3.58 | $0.0663 | 3.1 s / 5.5 s | 0 | 0 | 0 |
| haiku-5.5-medium | 13/18 | 47/54 | 13/17 | $0.455 | $0.0084 | 6.2 s / 22.8 s | 0 | 0 | 0 |
| luna-medium | 17/18 | 51/54 | 16/17 | $0.061 | $0.0011 | 4.8 s / 12.9 s | 0 | 0 | 0 |

Total spend $4.10. n/a (figures behind a cut tool result, not decided): standard 1 case / 3 runs, Haiku 2 cases /
5 runs, Luna none. Every n/a case passed its decided checks; the n/a figures are listed per trace and still need the
second-opinion audit.

## Per case (passing runs out of 3)

| Case | gpt-4o | Haiku | Luna |
|---|---|---|---|
| first-turn-landscaping-army | 3 | **2** | 3 |
| follow-up-state | 3 | 3 | 3 |
| follow-up-set-asides | **1** | 3 (n/a) | 3 |
| follow-up-why-first | 3 | 3 | **0** |
| greeting | 3 | **2** | 3 |
| off-topic-weather | 3 | 3 | 3 |
| what-can-you-do-roofing | 3 | **2** | 3 |
| known-id-due-date | 3 | 3 | 3 |
| expiring-va-janitorial | 3 (n/a) | 3 (n/a) | 3 |
| spend-va-janitorial | 3 | 3 | 3 |
| top-hvac-air-force | **2** | 3 | 3 |
| contact-fort-bragg-sb | 3 | 3 | 3 |
| incumbent-atlanta-va | 3 | 3 | 3 |
| niche-alpaca-montana | 3 | **0** | 3 |
| hourly-rate-janitor-florida | 3 | 3 | 3 |
| legislation-ndaa-status | 3 | 3 | 3 |
| action-weekly-alerts | 3 | 3 | 3 |
| map-hvac-texas (not a blocker) | 3 | **2** | 3 |

## Failures, first read from the traces

Labelled from the traces; the Gemini 4 Neon second opinion is still to come.

- **gpt-4o**: `follow-up-set-asides` (2 runs) and `top-hvac-air-force` (1 run) state figures and dates that are
  not in the tool results (a dollar total and deadline dates; "$23.9 million"). The tool results in those traces
  were not cut, so these read as real ungrounded figures.
- **Haiku**: says "NAICS" unprompted on the first turn, the greeting and the "what can you do" answer (one run
  each); states an unknown market as zero (`niche-alpaca-montana` "$0" in 3 of 3 runs; `map-hvac-texas` "there is no
  demand" in 1 run). Real answer-copy bugs.
- **Luna**: `follow-up-why-first` calls `find_opportunities` again in 3 of 3 runs on "Why did you put the first one
  at the top?" (no forcing: the planner chose it). The answer itself explains the ranking. Real extra call (cost and
  time), not a wrong answer.

## Against the target in the run prompt

| Mark | gpt-4o (baseline) | Haiku | Luna |
|---|---|---|---|
| Matches or beats gpt-4o on every case | baseline | no (5 cases worse) | no (1 case worse: follow-up-why-first) |
| No blocker regression | baseline | no (4) | no (1) |
| Zero fallbacks, zero truncation | yes | yes | yes |
| Cheaper per answer | baseline | yes (about 1/8) | yes (about 1/60) |
| TTFT p50 at most 5 s | 3.1 s | no (6.2 s) | yes (4.8 s) |
| TTFT p95 at most 10 s | 5.5 s | no (22.8 s) | no (12.9 s) |
| Zero real bugs behind n/a | pending audit | pending audit | none to audit |

No arm meets the target yet. Luna is closest: more cases at pass^3 than gpt-4o (17 vs 16), about 1/60 of the cost,
median time to first token under the bar, one regression (an extra search on a "why" follow-up) and a slow tail.
Haiku at effort medium is slower than the bar and has five regressions in answer copy.

Selecting an arm still requires the held-out check (6 `heldout-*` cases) before any production change, and
production stays on gpt-4o until Eric changes it.

## Next

1. Second opinion (Gemini 4 Neon) on every failure and every n/a trace.
2. Offline fixes with a test each, then a focused re-run of the affected cases only: Luna's extra search on a
   ranking follow-up; Haiku's "NAICS" and unknown-as-zero copy; gpt-4o's ungrounded figures are a production bug
   in their own right.
3. Luna's slow tail (`incumbent-atlanta-va` 23 s, `map-hvac-texas` 12 s): check where the time goes before
   changing the latency bar.
