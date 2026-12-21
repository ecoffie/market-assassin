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

## Timed run: luna-low vs gpt-4o, same build (2026-12-15, later)

- **Build:** branch `claude/project-thread-n4bn1a-lunalow-run` at `b9bf5d4ff01bd202312f1faa8c5e6a56ce412dab`. This is the build above plus PR #3496 (the signed-figure fix and per-step timing). It ran on a preview deployment of that commit.
- **Run:** the same 18 train cases, 3 runs each, gpt-4o first, then luna-low, in one invocation. Spend $3.63.
- **Review first:** Gemini 4 Neon reviewed PR #3496 and this run prompt and said GO, with no blocking findings.

| Arm | pass^3 | per-run | cost/answer | TTFT p50 / p95 | median s/answer |
|---|---|---|---|---|---|
| gpt-4o (`standard`) | 17/18 | 52/54 | $0.0661 | 3.0 s / 19.9 s | 3.5 s |
| GPT-6 Luna, answer effort low | 18/18 | 54/54 | $0.0011 | 3.3 s / 9.7 s | 4.0 s |

- Both arms had 0 fallback, 0 ungraded and 0 truncated turns.
- gpt-4o failed `top-hvac-air-force` in 2 of 3 runs. This is its known "$23.9 million" rounding slip, which is in no tool result.
- gpt-4o had `expiring-va-janitorial` n/a in all 3 runs. The undecided figures are the window dates (2027-03-15, 2027-12-15) past the 200,000-character trace cut.
- luna-low had no fails and no n/a.

**luna-low meets both train marks on this run:** 18/18 on quality, and 3.3 s / 9.7 s against the 5 s / 10 s ceiling.

### Where the time goes (per-step timing, all 54 turns per arm timed)

| Median per turn | gpt-4o | luna-low |
|---|---|---|
| planner | 959 ms | 1,248 ms |
| tools | 906 ms | 854 ms |
| answer request to first model token | 531 ms | 507 ms |

- At the median, the only gap is the planner: Luna's is about 0.3 s slower.
- The tail is tool time, not answer reasoning:
  - **Luna `follow-up-why-first` run 2 (21.9 s).** 19.4 s was in `find_predecessor_award`. Luna called it on a "why" follow-up. That tool is still offered there; only the search tools are withheld.
  - **`incumbent-atlanta-va`.** `search_past_contracts` took 2.8 to 7.4 s on Luna (limit 100) and 3.4 to 45.1 s on gpt-4o (default limit), so the tool itself is slow on both arms.
- The 5 to 6 s band is a mix of planner spikes (`greeting` 4.4 s, `known-id-due-date` 2.7 s) and short answer reasoning (172 to 276 tokens).

Next: the one-shot held-out check, luna-low vs gpt-4o, after a Neon review of its prompt.

## One-shot held-out check: luna-low vs gpt-4o (2026-12-16 UTC)

- **Build and host:** the same build as the timed run (`b9bf5d4`) on the same preview deployment.
- **Review first:** Gemini 4 Neon reviewed the run prompt (GO WITH FIXES, three prompt-only fixes, applied before the run).
- **Run:** the 6 `heldout-*` cases, which were never used for tuning, 3 runs each, one invocation, gpt-4o first. Spend $1.15.
- **Integrity:** every turn ran on its own arm's planner and answer model. There were 0 fallback, 0 ungraded, 0 truncated and 0 n/a turns. All 3 runs of the Texas follow-up ran in their parent's session.

| Arm | pass^3 | per-run | cost/answer | TTFT p50 / p95, per run (n=18, interpolated) | slowest answer | median s/answer |
|---|---|---|---|---|---|---|
| gpt-4o | 6/6 | 18/18 | $0.0629 | 3.6 s / 18.5 s | 19.0 s | 4.3 s |
| GPT-6 Luna, answer effort low | 6/6 | 18/18 | $0.0008 | 3.0 s / 6.7 s | 11.75 s (2nd slowest 5.8 s) | 3.8 s |

**Against the pass mark:**
- **Quality: pass.** luna-low went 3/3 on every case, matching gpt-4o.
- **Cost: pass.** luna-low is about 75 times cheaper per answer.
- **p50 and seconds per answer: pass.** Both are faster than gpt-4o.
- **p95: mixed.** The interpolated p95 passes. The nearest-rank p95 on 18 answers is the single slowest answer, and that misses at 11.75 s. It is reported here, not rounded to a pass.

That slowest answer was `heldout-spend-dhs-cyber` run 2. 8.4 s of its time was in `get_agency_spending_detail`. On the same case gpt-4o called `get_agency_intel` and spent 13 to 17 s in the tool on every run.

**Conclusion:** luna-low holds gpt-4o's quality on both the train and held-out sets, at about 1/75 of the cost and with a faster median. The remaining slow answers on both arms come from slow tools, not from the model.
