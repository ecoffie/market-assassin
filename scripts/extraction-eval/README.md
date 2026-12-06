# Extraction eval: compliance-matrix gold set

Answers one question: **which model should run Mindy's extraction job?** Today that
job is the compliance matrix (`src/lib/proposal/compliance-matrix.ts`). It runs on the
`extraction` chain in `src/lib/llm/call-llm.ts`: Groq Llama 3.1 8B, then Llama 3.3 70B,
then GPT-4o mini.

Every candidate runs through the production pipeline: the same prompts, document
windows, truth gate (`matrix-verification.ts`) and merge as the hosted
`extract_compliance_matrix` tool. Only the model changes. So a score difference
comes from the model, not from the harness.

## What it measures

| Column | Meaning |
|---|---|
| **Recall** | Share of the gold anchors (real obligation sentences) that a row passing the truth gate covers. |
| **Category right** | Of the anchors found, the share given the reviewer's category. |
| **Invented rows** | Share of the model's rows that the truth gate withheld. This means a quote not in the document, from the wrong document, missing, or a requirement stating figures its quote doesn't carry. No answer key is needed, so it covers every row. |
| **Windows ok** | Calls that returned usable output, out of calls planned. Failures and timeouts count against the model. |
| **Cost per case** | Measured from token counts × the price in `models.json`. "unknown" means a price or token count was missing. It never means $0. |
| **Call p50 / p95** | Time per extraction call. |

The deadline defaults to production's 42 s, so a slow model loses windows the way it
would for a customer. `--no-deadline` measures quality alone.

## The gold set

One file per solicitation in `gold/`. Each anchor is a sentence copied word for word
from one document, plus a category.
- **Not from any model's output.** Candidates come from a deterministic sentence filter
  (`src/lib/evals/extraction/gold.ts`). They are spread across the documents the
  extractor reads and across each document's length. A key drafted by a model would
  reward models that read the way that model reads.
- **A sample, not every obligation.** It scores what a model found. What it invented
  is scored by the truth gate.
- **Gold only after a person reviews it.** `reviewed_by` stays null until someone has
  checked every anchor. Until then, every report is titled DRAFT.
- **Pinned to the exact text.** Every document's sha256 is stored, including documents
  with no anchor. If a re-fetched package changed, gained or lost a document, validation
  fails rather than moving the anchors or silently changing what the model reads.

## Steps

Run these from the repo root on a machine with `.env.local`. Steps 1–2 only read the
database. Step 3 is offline. Step 5 calls the model endpoints.

**1. Pick cases.** A seeded random sample of PUBLIC SAM notices from `sam_opportunities`
(our SAM cache; no live SAM call): solicitation-type notices with attachments listed,
spread across notice types and industries. `SEED`, `N` and `DAYS` make it reproducible.
```bash
npx tsx --env-file=.env.local scripts/extraction-eval/pick-cases.mts
```
This repo is public. Cases are never chosen from customer activity (saved, pursued or
uploaded notices), so the case list and gold files reveal nothing about our customers.
Each gold file records its `selection` rule and `validateGold` rejects any source that is
not a public rule; `selection-source.unit.test.ts` fails if any extraction-eval code reads a
customer table. `cases.json` is a git-ignored working list; the reviewed `gold/*.json`
files are committed (they hold only public SAM text).

**2. Snapshot packages.** Uses the hosted tool's own loader, with writes switched off. Skips
packages outside 10K–400K characters (the sizes the extractor sees in production) and stops
once it has `N` snapshots, which is why step 1 picks twice as many candidates.
```bash
npx tsx --env-file=.env.local scripts/extraction-eval/snapshot.mts
```

**3. Draft answer keys.** About 20 candidate anchors each.
```bash
npx tsx scripts/extraction-eval/draft-gold.mts
```
Add the existing hand-made VA benchmark (already reviewed). It needs its snapshot, so
first add that notice to `cases.json` and run step 2:
```bash
npx tsx scripts/extraction-eval/draft-gold.mts --from-anchors scripts/acceptance/fixtures/compliance-matrix-completeness-anchors-36C24226Q0857.json --notice <notice_id>
```

**4. Review each draft.** Budget 10–15 minutes per solicitation. Open
`gold/<notice_id>.json` beside the document:
- Delete any anchor that isn't a real thing a bidder must do: boilerplate the bidder
  can't act on, a definition, or a duty that belongs to the government.
- Fix each `category`: `submission`, `evaluation`, `technical`, `past_performance`,
  `pricing`, `admin` or `other`.
- Add any important obligation the filter missed. Copy the sentence exactly. Every
  document in the snapshot is already pinned in `documents`, so nothing else changes.
- Set `reviewed_by` and `reviewed_at`.

Keep at least 10 anchors per solicitation.

**5. Run models.**
```bash
npx tsx --env-file=.env.local scripts/extraction-eval/run-eval.mts --limit 2          # smoke run
npx tsx --env-file=.env.local scripts/extraction-eval/run-eval.mts                    # every model
npx tsx --env-file=.env.local scripts/extraction-eval/run-eval.mts --only openai/gpt-4o-mini
```
Each run is fingerprinted (gold files, snapshot hashes, case limit, deadline mode).
`compare.md` merges an earlier model's row only when its fingerprint matches; rows from a
different gold set or settings are dropped with a note. Read `out/compare.md` for the table, and `out/runs/<model>/cases.md` for misses per
solicitation.

### In the eval harness

The same run is the harness suite `extraction`, with the harness's budget stop, run history, baselines and config comparison:
```bash
npm run eval -- --suite extraction --config openai/gpt-4o-mini --budget-usd 5
npm run eval -- --suite extraction --configs groq/llama-3.1-8b-instant,openai/gpt-4o-mini --budget-usd 10 --compare
```
A case passes at recall ≥ 0.8, invented share ≤ 0.25 and every window ok (`--min-recall`, `--max-invented`). A case without a reviewed gold file (`--draft` to score drafts), its local snapshot, the model or its key is ungraded with the reason. Every call checks the budget before it is sent; a model without a price is unmeasured, which stops the run.

### One key for every model: OpenRouter

`models-openrouter.json` runs the three production baselines and the dashboard's
challengers through one `OPENROUTER_API_KEY`. The baselines are pinned to the provider
production uses (Groq, OpenAI) with fallbacks off, so their speed and output match production.
```bash
npx tsx --env-file=.env.local scripts/extraction-eval/run-eval.mts --models scripts/extraction-eval/models-openrouter.json
```
In a Claude Code cloud session, Node's built-in fetch ignores the session proxy. Prefix
the command with `NODE_USE_ENV_PROXY=1`. Where the proxy injects the key, also set
`OPENROUTER_API_KEY=proxy-injected`.

## Adding a candidate

Add an entry to `models.json`. Any OpenAI-compatible endpoint works. Examples:

```json
{ "id": "openrouter/<vendor>/<model>", "base_url": "https://openrouter.ai/api/v1", "model": "<vendor>/<model>",
  "api_key_env": "OPENROUTER_API_KEY", "price_in_per_m": null, "price_out_per_m": null, "price_source": "fill from the provider's page" }
```

```json
{ "id": "ollama/<model>", "base_url": "http://localhost:11434/v1", "model": "<model>",
  "price_in_per_m": 0, "price_out_per_m": 0, "price_source": "local hardware, no per-token price", "json_mode": false }
```

`extra_body` passes provider-specific fields, such as a reasoning-effort setting. For
a shortlist, see the Mindy Model Benchmarks dashboard (public Artificial Analysis
scores, 2026-12-05). Its "Extraction (compliance matrix, bulk fields)" job lists the strongest cheap models.
Small open-weight models are worth adding here, because only this test shows how they
do on Mindy's documents.

## Files

| File | Role |
|---|---|
| `pick-cases.mts` | Step 1, writes `cases.json` |
| `snapshot.mts` | Step 2, writes `out/snapshots/<notice>.json` (git-ignored) |
| `draft-gold.mts` | Step 3, writes `gold/<notice>.json` (draft) |
| `run-eval.mts` | Step 5, writes `out/runs/<model>/` and `out/compare.md` |
| `models.json` | Production baselines on their direct endpoints (Groq, OpenAI keys) |
| `models-openrouter.json` | Baselines + dashboard challengers through one OpenRouter key |
| `src/lib/evals/extraction/` | Gold validation, the anchor proposer, scoring, model caller, case runner (unit-tested) |

## Later uses

The same scorer can serve as a reward for training a small open model on this job (the
approach Applied Compute takes for enterprises). Don't do that before the gold set is
reviewed. A reward computed from an unreviewed key trains toward its mistakes.
