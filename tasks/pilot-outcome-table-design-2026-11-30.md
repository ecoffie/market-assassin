# Pilot outcome table: design (2026-11-30)

**Ask (Release Bay, Eric's priorities):** "Pilot-outcome table, design only, with a migration file not applied. Pilots must feed standards."
**Eric, 2026-11-30:** pilots are government-only (ACC, VA, Navy to start); the store is keyed by agency, then pilot, and the evidence view buckets per standard AND agency.
**MRR fields (agreed with Agent 2, 2026-11-30):** `report_version`, `preset_id` (demo presets are excluded from the evidence view), `reviewed_by` (a staff-entered buyer decision counts as unknown until a second person reviews it), and an idempotent import key. The acceptance runner stays read-only: it writes a local JSON and a separate dry-by-default importer writes rows (`--go --expect-count`), each run needing Eric's OK.
**Status:** the migration `supabase/migrations/20261130_pilot_outcomes.sql` is written and **NOT applied**. Apply only after Eric's go, with `--only`. No writer is built.

## Why
- Pilots (the ACC-Orlando Market Research Report work first) produce the strongest evidence we will ever get about whether a standard is right. For example: did MRR §12's rule-of-two call match the contracting officer's determination? Did OBS-001's participation figure match what the office reports?
- Today that evidence lives in chat and repair-ledger rows. Nothing ties it back to the standard, so a standard's maturity can't be argued from field results.

## Shape
| Object | Purpose |
|---|---|
| `pilots` | one row per pilot. `pilot_id` slug; buyer office key (not a person); buyer kind; product; status; dates; **success criteria, written before outcomes arrive** |
| `pilot_outcomes` | **append-only** evidence, one row per observed outcome, each tied to `standard_ref` |
| `pilot_standard_evidence` (view) | per standard: outcomes, supporting, contradicting, unknown, number of pilots, first and last observed. Current rows only (superseded rows are dropped) |

**`standard_ref`** takes one of these forms:
- `OBS-nnn`: an Observatory metric;
- `MRR-§n`: a Market Research Report section;
- `CHECK:<id>`: a deterministic acceptance check, e.g. `CHECK:s12-no-not-met-from-empty-pool` from `src/lib/mrr/acceptance-checks.ts`;
- `NONE`: a value or adoption outcome that tests no standard.

**`outcome_type`** is one of acceptance_check, buyer_decision, correction, time_to_deliver, adoption.
**`result`** is one of pass, fail, agree, disagree, unknown, not_applicable.

## Rules built into the schema
- **Unknown is never a pass.** `unknown` is its own bucket in the view and is never counted as supporting.
- **A claim needs ground truth.** A pass, fail, agree or disagree must name `ground_truth_source`: contracting_officer_determination, award_record, solicitation_document, buyer_feedback, independent_review or automated_check. This is enforced by CHECK.
- **A failure names its defect class.** Fail and disagree require `defect_class`, so a repair-ledger row can cite it.
- **Append-only.** A trigger refuses UPDATE and DELETE. Corrections are new rows with `supersedes_id`, so the evidence trail can't be rewritten.
- **No PII.** `buyer_org_key` is an office identifier. Requirement text is referenced by hash (`deliverable_ref`), never stored.
- **Security.** RLS is on with no client policies, and privileges are revoked from PUBLIC, anon and authenticated. The service role may only SELECT and INSERT outcomes.

## How it feeds standards (next steps, not built)
1. **Writer:** a small script or admin action that records an outcome. Acceptance runs (`scripts/acceptance/mrr-acceptance.mts`) can write `acceptance_check` rows automatically with `ground_truth_source='automated_check'`. Buyer decisions are entered by staff.
2. **Methodology:** each Observatory standard shows its pilot evidence (supporting / contradicting / unknown, n pilots) next to its lifecycle. A maturity promotion (Beta → Production) must cite this view, and a contradicting outcome opens a review.
3. **Publications:** a published finding may cite pilot evidence only from rows with a named ground-truth source.

## Open questions for Eric / Release Bay
- Should `buyer_org_key` be a SAM office code or a USASpending agency code? The design allows either; the writer should pick one.
- Should staff-entered buyer decisions need a second reviewer before they count as supporting? The design records `recorded_by` only.
