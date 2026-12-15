# Standard chat: luna-low on the 18 train cases (2026-12-15)

Follows `std-chat-rerun-affected.md` (same day). There, Luna at answer effort medium passed every case, but its time to first token missed the ceiling (p50 at most 5 s, p95 at most 10 s). Eric's call: test luna-low on the train cases first, and keep the one-shot held-out set until one Luna setting passes both quality and speed.

## Setup

- **Code:** PR #3487 at `83968bf0` plus the luna-low arm pinned to OpenAI only (PR #3495). Branch `claude/project-thread-n4bn1a-lunalow-run` at `b76817913a43e411f5ae5f0c36c54134e0e45f7c`, a preview build of that exact commit, test account only.
- **Cases:** the 18 std: train cases x 3 runs, luna-low only. There were no held-out cases.
- **Checks:** deterministic only.
- **Spend:** $0.0626 (cap $0.50).
- **Raw files:** on the runner's machine under `benchmark-runs/std-chat-luna-low-train-2026-12-15`, not in git.
- **Arm integrity:** planner and answer were `gpt-6-luna` on 54/54 turns, with 0 fallback, 0 ungraded, 0 truncated and 0 n/a.

## Results

| Arm | pass^3 | per-run | cost/answer | TTFT p50 / p95 (case means) | TTFT p50 / p95 (all runs) | median s/answer |
|---|---|---|---|---|---|---|
| GPT-6 Luna, answer effort low | 17/18 | 53/54 | $0.0012 | 4.0 s / 12.6 s | 3.7 s / 19.8 s | 4.2 s |

For reference on the same cases: gpt-4o 3.1 s / 5.5 s, and Luna medium 4.8 s / 12.9 s (`std-chat-replace-gpt4o.md`).

**Verdict:** luna-low misses the speed mark on p95. It also missed the quality mark by one run, but that miss is a grader artifact (below). The held-out check was not run.

## The one failed run is a grader artifact

`incumbent-atlanta-va` run 2 failed `grounded_figures` on "$5.89K". Mindy's renderer wrote "Army Corps of Engineers Civil Works -$5.89K". The tool returned `"obligated": -5887.28`, which is a de-obligation, so the figure is right. The figure checker dropped the minus sign, so the value looked invented. PR #3496 fixes this: a minus written right before the `$` keeps its sign, and a dropped sign is still flagged. With the fix, luna-low is 18/18 on quality.

## Where the slow turns spend their time

Eleven turns took more than 5 s to the first token, and 7 of them used 0 answer reasoning tokens:

- The two slowest took 24.7 s (`follow-up-why-first`, one `find_predecessor_award` call) and 24.0 s (`top-hvac-air-force`, one `search_contractors` call).
- A turn that renders Mindy's own records sends them before the answer model runs. On those turns the first token measures only the planner and the tool. `hourly-rate-janitor-florida` run 1 was one of these: 19.8 s, `get_pricing_intel`.
- `incumbent-atlanta-va` took 19.0 s with `search_past_contracts` at limit 100, and 12.2 s at limit 25. gpt-4o used the default and took 3 to 7 s on 2026-12-15.

The slow tail is mostly planner or tool time, not answer reasoning. The traces did not record per-step times, so they cannot split planner time from tool time. PR #3496 adds per-step timing to preview traces: each planner call, each tool's run time, the answer request and the first model token. The next run will show which step is slow before any speed fix is chosen.
