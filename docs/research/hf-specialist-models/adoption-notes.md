# Adoption notes: the two $0 results worth turning into product changes (2026-12-15)

Design notes only. No product code changes in this study and no product PR yet. Each change below would be its own
builder PR, with its own tier, review and frozen before/after test.

## 1. MiniLM-L12 cross-encoder as a relevance signal (from P7)

**What was measured.** `cross-encoder/ms-marco-MiniLM-L12-v2` (33M, Apache-2.0, clean-room) scored AUC 0.767 / 0.749
against hand labels, vs 0.617 / 0.618 for the literal matcher. It did not reach the frozen 0.85 bar. The two labelled
sets are `tests/fixtures/anyword-matching-2026-11-14/` and `saved-search-relevance-2026-11-14/`. **They are the
anyword (/try) and saved-search matching tasks, not MRR buyer history.** Moving the model to MRR is an extrapolation
that needs its own test.

**Where it would plug in.**
- MRR: `src/lib/mrr/section-9-history.ts` calls `awardRelevance()` (`src/lib/mrr/award-relevance.ts`) once per
  buyer-history award, with `requirement = req.keyword`. The result's `basis` (`description` / `code` / `none`) feeds
  `countRelevance`, `relevanceSummary`, decision-brief, workspace DTO and evidence buckets.
- The measured tasks, anyword matching and saved-search relevance, are the closer fit. Start there if the goal is
  to ship what was actually tested.

**Proposed shape.**
- Keep `awardRelevance()` as the claim. The model adds a separate ordering signal, `semanticScore` from 0 to 1, used
  to sort awards and to label rows "likely related, description does not name the requirement". It never upgrades a
  row to `basis: 'description'`. This follows the "A MATCH IS A CLAIM" rule (`docs/agents/search-and-matching.md`):
  a 0.75-AUC model is evidence to look at, not proof.
- A missing description stays missing. No score is computed on `null` or on pricing-type text ("FIRM FIXED PRICE").
  Unknown is never zero.
- Runtime options:
  - (a) In-process ONNX through `@huggingface/transformers` with the q8 model (~35 MB). It adds a dependency, and a
    `package.json` change makes the PR HIGH. It also adds a cold start, and per-batch latency on serverless CPU needs
    measuring; P7 measured 0.30 s per 50 items on an M5 Pro GPU.
  - (b) A small self-hosted inference endpoint. That adds a vendor, a cost and an availability failure mode.
  - Either way, a timeout or failure falls back to today's literal matcher and the row says "not scored". It is never
    treated as "not relevant".

**Must happen first.**
1. Data: the Vandenberg sample has 25/25 history awards titled "FIRM FIXED PRICE" with null descriptions. Check
   whether current MRR still loses the award description. If it does, fix that upstream first; no scorer can read a
   missing description.
2. Build a frozen MRR-specific labelled set (buyer-history award vs requirement, fresh samples, never tuned on) and
   score literal vs MiniLM on it.
3. Before/after on saved MRR samples through `verify-mindy`, plus a cross-LLM review.

## 2. Logistic follow-on rescue for production's "unknown" (from P2)

**What was measured.** A 13-feature logistic regression was trained on dev109 only, with 5-fold OOF and a threshold
of 0.75 chosen on dev109. Applied only where `matchFollowOn` returned `unknown`, it rescued 4 of 14 on holdout47 and
3 of 17 on post-cutoff58, all exact PIIDs, with 0 wrong. The frozen bar was 5 of 17, so it is NOT MET. It ran in about
1 ms per pool. **The sample is small: 7 right and 0 wrong still leaves a true error rate up to about 40% (rule of
three, 3/7).**

**Where it would plug in.**
- `src/lib/recompete/followon-match.ts` `matchFollowOn()` returns `unknown` on three paths: no candidate, nothing left
  after screening, or "best candidate repeats too little of the description" (line ~286). Only the third path has a
  screened pool for the model to rank.
- `src/lib/recompete/find-followon-any.ts` consumes it. A match result is written (`unknown` and `failed` write
  nothing, line ~215), so a rescue becomes a write. **That makes it a database-writer change, i.e. HIGH.**

**Proposed shape.**
- A pure TS function `rescueUnknown(parent, screenedPool)` with frozen coefficients in a JSON file: the StandardScaler
  mean and scale plus 13 weights from one fit on all of dev109. Features are the same 13 as
  `extract_tabular_features` in `scripts/research/hf-specialist-models/run_p2_followon_matcher.py`: `prod_idf_sim`,
  unique-word flag, same UEI or parent, same name, same or different state, same office, same NAICS, same PSC, month
  gap absolute and signed (clipped), log amount ratio, short-description flag.
- It runs only on the low-similarity `unknown` path. It returns kept or lost by family exactly as P2 did, and never
  calls lost on a narrowed search. Its reason text says it is a ranked rescue with its probability. The rescued
  outcome is labelled separately from a rule match so it can be counted, audited and switched off.
- Parity oracle: a script that runs the TS function on the frozen P2 pools and must equal the Python probabilities
  to 1e-6. This is the same pattern as `scripts/recompete-parity.ts`.

**Must happen first.**
1. A fresh unseen labelled set (new parents, not dev109, holdout47 or post-cutoff58) to confirm 0 wrong at that
   threshold. agy's P2 README says the same.
2. Behind a flag, off by default. The flag flip is Eric's call.
3. HIGH path: two independent reviews plus Eric's "merge N".

## Not proposed

P1 TabPFN, P4 checkers, P5 2b and the ettin rerankers. P5 500m (narrow pass on one document) waits for part B on 20
messy RFPs before any adoption note.
