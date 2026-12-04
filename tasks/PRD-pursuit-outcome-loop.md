# PRD: Pursuit Outcome Loop (step 1: saved pursuit → award → outcome)

**Status:** §0 APPROVED by Eric as recommended (relayed by Agent 4, 2026-11-29). §9 measured (Claude Local, read-only, 2026-11-29). No code yet. The migration (§6) is written, then applied only with `--only` after Eric's explicit OK.
**Owner:** Eric / Data Core (Agent 3)
**Date:** November 28, 2026
**Trigger:** Step 1 of Eric's Applied Compute note: close the loop from "what a customer pursued" to "what happened". The note itself lives outside this public repo.
**Constraints this must respect:**
- The Solicitation Family freeze (CLAUDE.md, "Solicitation identity sequence"). **Lazy only, no fleet backfill.** No award or recompete **auto-merge into a family**.
- Data-integrity rules (`docs/agents/data-integrity.md`). **Unknown is never zero.** A displayed number needs provenance.

---

## 0. Decisions (Eric: "approve the outcome loop as recommended", 2026-11-29)

| # | Decision | Status |
|---|---|---|
| 1 | Outcome table (§6) | **Approved in principle.** The migration is written, and applied (`--only`) only after the §9 measurements are recorded. They are now (§9.1). Because the warehouse link rate is low, step 1 ships SAM award notices plus an explicit "not established". |
| 2 | Trigger points (§7) | **Approved as written:** lazy per pursuit, no sweep. |
| 3 | Customer wording (§8) | **Approved:** "Awarded to another firm", never "Lost" unless the customer marked the pursuit Submitted. |
| 4 | UEI source of truth (§5.3) | **v1 = the profile UEI only.** SAM-verified alternate UEIs come later. |
| 5 | UEI capture at the first market map (§5.5) | **Approved:** inline, SAM-verified, never blocking. |

The original questions, kept for the record:

1. **Approve the outcome table** (§6) for a migration, applied with `--only`.
2. **Approve the trigger points** (§7). It's lazy per pursuit; there's no cron sweep over every pursuit.
3. **Approve the customer-facing wording** (§8), especially that "Awarded to another firm" is never shown as "Lost" unless the customer marked the pursuit Submitted.
4. **Decide the UEI source of truth** for "is the winner the customer": the profile UEI only, or the profile plus SAM-verified alternate UEIs (§5.3).
5. **Approve UEI capture at the first market map** (§5.5), not at signup. Only **24 of 130 paying customers** have a UEI on file (Claude Local, 2026-11-28), so without it the loop can almost never say "won".

---

## 1. Problem

A customer saves a pursuit (`user_pipeline`), moves it through Tracking → Pursuing → Bidding → Submitted, and then the trail goes cold:
- **Mindy never learns the result.** The Won/Lost stages are set by hand. Most pursuits stay "Submitted" or "Tracking" forever after the award.
- **The customer has to look up the award on USAspending themselves** to learn who won, for how much, and whether it was even awarded.
- **Mindy can't learn.** There's no record linking "we recommended / they pursued X" to "X was awarded to Y for $Z". Without that we can't measure answer quality, win rates by pathway, or which signals predicted a win (the point of the Applied Compute note).

## 2. Goals and non-goals

**Goals (step 1):**
- For each saved pursuit, establish **whether its solicitation has been awarded, to whom, when and for how much**, from official records only, with the evidence behind every link.
- Classify the outcome **for this customer**: `won`, `lost`, `awarded_other` (they didn't submit), `cancelled`, `no_award_yet`, `not_established`.
- Store it **per pursuit, lazily**, so it shows on the pursuit and can be counted later.

**Non-goals (step 1):**
- No fleet backfill of the 44K-family or 3,729-family populations (frozen).
- No merging awards into the Solicitation Family. The outcome is a **separate link with its own evidence**, not a new family member.
- No auto-moving a pursuit's stage. We **suggest** "Mark as Won?" and the customer confirms.
- No predictions and no "you should have won" claims. That's a later step of the loop.

## 3. Sources and the join path (official records only)

| Step | From | To | Key | Notes |
|---|---|---|---|---|
| A | `user_pipeline` row | the solicitation | `notice_id` → `sam_opportunities.solicitation_number`, or `family_id` → the family's `solicitation_number` + aliases (Family v1) | Lazy Family v1 already persists confirmed identity on save; reuse it, never re-derive. |
| B1 | solicitation number | award(s) | USAspending / warehouse `awards.solicitation_identifier` (FPDS) = solicitation number, normalized (trim, upper-case, strip dashes and spaces) | **Primary.** BigQuery `awards` carries `solicitation_identifier` (`build-derived.sql`). One solicitation can produce several awards (multiple award, lots). |
| B2 | solicitation number | award notice | `sam_opportunities` notice of type Award Notice with the same solicitation number: `awardee_uei`, `award_date`, `award_amount` | **Secondary / corroborating.** Fill rates must be measured first (§9). |
| C | award | winner | `recipient_uei` (USAspending) / `awardee_uei` (SAM) | UEI only, never name matching for the won/lost decision. |
| D | pursuit owner | the customer's UEI(s) | profile UEI (+ SAM-verified alternates if Eric approves, §5.3), captured as in §5.5 | Without a customer UEI, `won` / `lost` are impossible: we show "Awarded to <firm>" (`awarded_other`) with no won/lost judgement, and prompt for the UEI. |

**Cancellation:** a SAM notice for the same solicitation whose type is a cancellation, or whose title/description states the solicitation was cancelled. That second form is a labelled text signal, weaker than the notice type.

## 4. Outcome states

| Outcome | Rule (all evidence from official records) | Shown to the customer as |
|---|---|---|
| `won` | An award under this solicitation has `recipient_uei` = a customer UEI | "Awarded to you on <date> ($X)" |
| `lost` | An award exists to another UEI, **and** the pursuit reached `submitted` (or the customer marked it so) | "Awarded to <firm> on <date> ($X)" + "Mark as Lost?" |
| `awarded_other` | An award exists to another UEI, and the customer never marked it Submitted | "Awarded to <firm> on <date> ($X)", with no won/lost judgement |
| `cancelled` | A cancellation notice for the solicitation, and no award found | "Cancelled on <date> (notice)" |
| `no_award_yet` | Solicitation found, no award or cancellation in any source as of `checked_at` | "No award found yet (checked <date>)". **Never "lost"**, and never counted as a loss. |
| `not_established` | The solicitation itself couldn't be resolved (no notice_id, no confirmed family), or a source failed | "Outcome not established", with the reason |

**Multiple awards** (multiple-award contracts, lots) give one outcome row per pursuit and a list of matched awards. `won` if any award is to a customer UEI. `lost` / `awarded_other` lists the winners.

## 5. Matching rules and provenance

### 5.1 Evidence classes (mirror Family v1's vocabulary)

**Step 1 (SAM-primary, per §9.1; confirmed with Agent 2, 2026-11-29):**

- `CONFIRMED`: a **SAM Award Notice** whose solicitation number equals the pursuit's confirmed solicitation number, or a confirmed family alias, after normalization. That's identifier equality on an official award record.
  - If a warehouse award (`awards.solicitation_identifier`) agrees on the same awardee UEI, it's recorded as corroboration (`corroborated_by: 'usaspending_awards'`), not as a separate class.
  - The warehouse check is optional: behind its own flag, off by default, cache-first and byte-capped. Step 1 works without it.
- `CANDIDATE`: a near match only (for example a prefix match after normalization, or a PIID prefix match). **Shown only as "possible award, please confirm"**, and never classified won or lost.
- `SUPPORTED` is unused in step 1.
- A `CANDIDATE` link never sets `won` / `lost` / `awarded_other`.
- `won` additionally requires UEI equality (profile UEI = `awardee_uei`).
  - SAM fills `awardee_uei` on 43.4% of notices. A notice without it never yields `won`: it shows the awardee name as `awarded_other`, or `lost` if Submitted.
  - Name similarity never decides.

**Normalization:**
- Trim, upper-case, strip dashes and spaces.
- Strip the suffixes `-P<digits>` and `-PR<6+ digits>` before matching.
- A value isn't a solicitation number when it fails `isSolicitationIdentifier`, or when the raw value contains a lowercase letter or an underscore. It stays `not_established`, and the excluded count is reported.

**Cancellation basis:** `notice_type` containing "cancel", or a title stating the solicitation is cancelled. Never the description, which often mentions an earlier cancelled solicitation. A later award outranks a cancellation.

*Original warehouse-primary definitions (superseded for step 1):* `CONFIRMED` = warehouse `solicitation_identifier` equality; `SUPPORTED` = a SAM Award Notice agreeing on the UEI with a warehouse award.

### 5.2 Provenance stored with every outcome

The source (`usaspending_awards` / `sam_award_notice`), the award ids (`generated_internal_id` / PIID), the matched key and its normalization, the evidence class, `checked_at`, and the source's own last-modified date.

### 5.3 Customer identity

UEI equality only. Name similarity never decides won or lost. If Eric approves SAM-verified alternate UEIs (affiliates, a JV the customer is part of), the outcome records *which* UEI matched. A JV win is shown as "Awarded to <JV>, which includes you", never just "won", unless the customer confirms.

### 5.5 Capturing the customer's UEI (at the first market map, not signup)

**Measured:** only **24 of 130 paying customers** have a UEI on file (Claude Local, 2026-11-28). Without it, every awarded pursuit reads `awarded_other`, and the loop can't learn wins. Asking at signup adds friction before first value and is skipped (the Potato P2 principle: value before qualification).

**Proposal: ask at the moment it pays off for the customer.**
- **Where:** the first time a customer opens a market map / market report (or the first Ask Mindy answer that would use it), show one inline line: "Add your UEI so Mindy can show which of these you already hold and tell you when you win one." Then one field and a SAM lookup to confirm the legal name.
- **How it's verified:** the UEI must resolve in SAM (cache-first `lookup_sam_entity`). The confirmed legal name is shown back before saving. An unresolvable UEI isn't saved.
- **What it unlocks right away:** "You hold this contract now" on recompete rows (the gate already does this by UEI, `customer_is_incumbent`), size-standard eligibility per NAICS, and outcome `won` / `lost`.
- **Never:** a blocking modal, a required field before first value, or a UEI inferred from the company name.
- **Measure:** the share of paying customers with a verified UEI, before and 30 days after.

This is a small product change for Agent 2 (client) / Agent 1 (Ask Mindy wording). Data Core supplies the verify-and-save path and the stored field.

### 5.4 What is never inferred

- No award found ≠ lost.
- An archived pursuit ≠ cancelled.
- A notice past its deadline ≠ awarded.
- An award to another firm when the customer didn't submit ≠ lost.

## 6. Proposed schema (for Eric's migration approval; NOT applied)

```sql
-- supabase/migrations/2026MMDD_pursuit_outcomes.sql (proposal)
CREATE TABLE IF NOT EXISTS pursuit_outcomes (
  pursuit_id        uuid PRIMARY KEY REFERENCES user_pipeline(id) ON DELETE CASCADE,
  outcome           text NOT NULL CHECK (outcome IN ('won','lost','awarded_other','cancelled','no_award_yet','not_established')),
  evidence_class    text NOT NULL CHECK (evidence_class IN ('CONFIRMED','SUPPORTED','CANDIDATE','NONE')),
  solicitation_key  text,                 -- the normalized solicitation number that was matched
  awards            jsonb NOT NULL DEFAULT '[]'::jsonb,  -- [{source, award_id, piid, recipient_uei, recipient_name, award_date, obligated, matched_on}]
  customer_uei_matched text,              -- which customer UEI matched (won), null otherwise
  cancellation      jsonb,                -- {notice_id, posted_date, basis: 'notice_type'|'text'}
  reason            text,                 -- for not_established: 'no_solicitation_identity' | 'source_unavailable' | ...
  checked_at        timestamptz NOT NULL,
  source_watermark  jsonb,                -- {usaspending_awards_max_action_date, sam_opportunities_synced_at}
  confirmed_by_user boolean NOT NULL DEFAULT false,   -- the customer confirmed won/lost
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_pursuit_outcomes_outcome ON pursuit_outcomes (outcome);
-- RLS: same owner/workspace policy as user_pipeline (rows are readable only by whoever can read the pursuit).
```

- **One row per pursuit, upserted.** History of changes is *not* kept in step 1. If Eric wants the learning loop to see when the outcome changed, add `pursuit_outcome_events` (append-only) in step 2.
- **Additive and idempotent:** `IF NOT EXISTS`, no change to `user_pipeline`, no backfill.

## 7. When it runs (lazy; no fleet sweep)

1. **On pursuit open / pursuit list render:** compute if there's no row or `checked_at` is older than the re-check interval. Once a solicitation's response deadline has passed, re-check at most weekly; `won` / `lost` / `cancelled` rows stop re-checking once the customer confirms. Results are cached and the read is non-blocking (the pursuit renders, and the outcome fills in).
2. **On stage change to Submitted:** schedule a check after the response deadline.
3. **Ask Mindy:** `get_my_pipeline` reads `pursuit_outcomes` and never computes a fleet of them inline.
4. **Explicitly NOT:** a cron that walks every `user_pipeline` row. If Eric later wants a scheduled pass, it's bounded to pursuits the customer opened in the last N days, and it's a separate approval.

Lookup order is cache-first (CLAUDE.md rule 6). The BigQuery `awards` table / `usaspending_awards` comes before a live USAspending call. A live call is made only for the one pursuit, budgeted, with a failure giving `not_established` / `source_unavailable`, never `no_award_yet`.

## 8. Customer experience and wording

- **Pursuit card badge:** "Awarded to you", "Awarded to <firm>", "Cancelled", "No award found yet", or no badge while unchecked.
- **Won/lost confirmation:** "USAspending shows this was awarded to <firm> on <date>. Mark this pursuit as Lost?" The stage changes only on click.
- **Wording rules:**
  - Plain English, with no "FPDS" or "solicitation_identifier" in customer copy.
  - Every award line links to its USAspending award page.
  - "No award found yet" always carries "(checked <date>)".
  - Per Eric's no-date rule, quotable claim text carries no dates. The date here is the *check* date, shown as metadata, not part of a claim.
- **Ask Mindy:** "Your submitted pursuits: 3 awarded to you, 2 to other firms, 4 no award found yet." The counts come from `pursuit_outcomes` with its provenance, and `no_award_yet` is never folded into "lost".

## 9. Measure before building (read-only; Claude Local)

1. **Pursuits with a resolvable solicitation:** `user_pipeline` rows with `notice_id` or `family_id`, and how many map to a `solicitation_number`.
2. **USAspending link rate:** of those, how many have ≥1 warehouse award with `solicitation_identifier` = the normalized number. Split by agency, since DoD and civilian fill rates differ.
3. **SAM award-notice fill rate:** `awardee_uei` / `award_date` non-null on Award Notice rows.
4. **Normalization misses:** sample 50 solicitation numbers with no exact match, to tune the normalization (dashes, amendment suffixes, leading zeros).
5. **Customer UEI coverage:** pursuit owners with a profile UEI. Already measured for paying customers: 24 of 130 (2026-11-28). Re-measure for pursuit owners specifically, and after §5.5 ships.

If (2) is low, step 1 ships SAM award notices plus an explicit "not established" rather than a weak join (the 94-char-stub trap).

### 9.1 Measured (Claude Local, read-only, 2026-11-29)

| # | Measure | Result |
|---|---|---|
| 1 | Pursuits with a resolvable solicitation | 10,794 `user_pipeline` rows. 9,426 map to a solicitation number (4,591 distinct); 1,100 have a `notice_id` but no number. |
| 2 | Warehouse link rate (normalized number = `awards.solicitation_identifier`) | **19.0%** of pursuits (1,788). **DoD 0.5%** (24 of 4,790); civilian 38.0%. |
| 3 | SAM Award Notices | 59,571 rows. `award_date` ~100%, **solicitation number 100%**, `awardee_uei` 43.4%. |
| 4 | Normalization misses | Strip suffixes (`-P2`, `-PR16144890`). Exclude values that aren't solicitation numbers (`DetentionFacility…`, `FY27_Maxwell_…`, `RFICode300-01`). |
| 5 | Pursuit owners with a profile UEI | **81 of 674 (12%).** This is why §5.5 is approved. |

**Why (2) is low:** `awards.solicitation_identifier` is empty before 2026, and in May–mid-June 2026. It's an IDV identity column added on 2026-10-04, and only some windows were re-loaded since. It isn't missing at the source. See `tasks/awards-solicitation-identifier-gap-2026-11-29.md`: the backfill path exists (`repull_window`) and needs Eric's approval per window. (planned)

DoD is further depressed by USAspending's current ~4-month DoD publication delay (`tasks/awards-dod-publication-lag-2026-11-29.md`). (planned)

**Decision applied (per the rule above and §0.1):**
- **Step 1 = the SAM Award Notice join as the primary link.** The solicitation number is 100% filled. The awardee UEI is 43.4% filled, and when it's missing the outcome stays `awarded_other` / `not_established` with the awardee name, never `won`.
- **The warehouse is corroboration** where the identifier exists.
- **Everything else is an explicit `not_established`.**
- The normalization in (4) is a step-1 acceptance test.

## 10. Acceptance tests (when built)

- Normalization: `-P2` / `-PR16144890`-style suffixes are stripped before the match. Non-numbers (free text such as `DetentionFacility…`, `FY27_…`, `RFICode…`) never match and stay `not_established`.
- A SAM Award Notice with no `awardee_uei` never yields `won`. It shows the awardee name and stays `awarded_other` / `not_established`.

- A pursuit whose solicitation has a USAspending award to the customer's UEI gives `won`, `CONFIRMED`, with award id and link.
- An award to another UEI, with the pursuit Submitted, gives `lost`. The same without Submitted gives `awarded_other`, never `lost`.
- No award in any source gives `no_award_yet` with `checked_at`. Ask Mindy counts it separately and never as a loss.
- A source failure gives `not_established` / `source_unavailable`, never `no_award_yet`.
- A near-match only gives `CANDIDATE`, and no won/lost.
- A cancellation notice and no award gives `cancelled`; an archived pursuit alone stays `not_established`.
- A multiple-award solicitation lists every winner; `won` if any is the customer.
- No code path writes outcomes for pursuits the customer hasn't opened (no fleet backfill), proven by a test on the trigger.
- RLS: another user can't read someone's `pursuit_outcomes`.

## 11. Rollout and stop gates

1. Eric approves this PRD (§0).
2. The §9 measurements are run and recorded here.
3. Build behind a flag (`PURSUIT_OUTCOMES`), off by default; Agent 4 reviews.
4. **Stop:** the migration (§6) is applied with `npm run migrate -- --go --only <file>` only after Eric's explicit OK, then verified against the live DB.
5. Enable for internal accounts, review 20 real pursuits by hand, then the customer rollout on Eric's word.

## 12. Open questions

- Should `lost` require the customer's confirmation before it's ever *counted* (as opposed to displayed)? Recommended: yes, for any metric. Display can show "Awarded to <firm>" immediately.
- JV / teaming: if the customer was a sub on the winning team, step 1 shows `awarded_other`. Subaward data (FSRS) is sparse for M&O-style primes (measured 2026-11-28), so a "won as sub" signal is out of scope here.
- Task orders under an IDV the customer holds: the award's `solicitation_identifier` may be the order's, not the vehicle's. Step 1 matches whatever the pursuit saved (order or vehicle) and doesn't climb the IDV tree.
