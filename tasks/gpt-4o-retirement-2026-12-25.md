# gpt-4o / gpt-4o-mini retirement: the last seven defaults (2026-12-25)

Follows `tasks/gpt-4o-retirement-inventory-2026-12-12.md`. gpt-4o and gpt-4o-mini shut down **2027-01-14**
(OpenAI deprecations page; named replacement gpt-6-luna).

Already moved: callLLM openai slot (#3275), weekly + pursuit briefings (#3278), proposal chat (#3401).

Eric's decision (2026-12-25): change the remaining seven code defaults, no new flag. The models were already chosen:
gpt-6-luna replaced gpt-4o-mini on 2026-12-12 and matched gpt-4o on the standard-chat held-out set on 2026-12-16;
gpt-6.1-terra replaced gpt-4o for proposal chat on 2026-12-13.

| Slot (model-table) | Was | Now |
|---|---|---|
| `ASK_MINDY_SLOTS.chat` (answers when Claude can't) | gpt-4o | gpt-6-luna |
| `ASK_MINDY_SLOTS.downgrade` (over the monthly ceiling / unreadable spend) | gpt-4o-mini | gpt-6-luna |
| `ASK_MINDY_SLOTS.answerFallback` | gpt-4o-mini | gpt-6-luna |
| `briefing.daily:openai` | gpt-4o-mini | gpt-6-luna |
| `CALL_SITE_SLOTS.vaultDocParse` | gpt-4o | gpt-6.1-terra |
| `CALL_SITE_SLOTS.proposalBidGates` | gpt-4o | gpt-6.1-terra (2026-12-26, after its length run) |
| `CALL_SITE_SLOTS.bidNoBid` | gpt-4o | gpt-6.1-terra (2026-12-26, after its length run) |

`model-output-ceilings.json` (#3331) needs each new model's longest measured output for these jobs before the
defaults can change. No saved run recorded it (the Dec 15-16 standard-chat traces predate per-call planner usage; the
Dec 12 cap-parse and bid evals recorded no tokens), so it is measured with a length-only run:

- Ask Mindy: `luna-low` (planner on gpt-6-luna at effort none, as production) and `fallback-luna` (answer on
  gpt-6-luna at effort none after a forced primary failure) on a preview of this commit, 18 standard train cases, 1 run.
- `scripts/eval-briefing-daily.ts --model gpt-6-luna`, `scripts/eval-cap-parse.ts --model gpt-6.1-terra`,
  `scripts/eval-bid-models.mts --n 15 --models gpt-6.1-terra`.

Status 2026-12-26: five defaults move. The daily briefing waited for #3677 (incumbent field grounded against the
briefing's own holders; merged 2026-12-26). The two bid jobs followed after a length run on 8374072 with 15 inputs each from the support test account
and one internal account (bid gates longest 293 tokens, bid/no-bid 227, ceiling 2400 sent, every response named gpt-6.1-terra and
finished 'stop', exit 0; `docs/benchmarks/gpt4o-exit/bid-lengths-8374072.json`). No code default names gpt-4o or gpt-4o-mini now.

Not caught by any test: a Production env override back to a retiring name. `CHAT_OPENAI_MODEL` is set in
Production (Secret type, value unread on 2026-12-12) and overrides the chat default; it must be unset or on a current
model. `LLM_OPENAI_MODEL` was unset on 2026-12-12.
