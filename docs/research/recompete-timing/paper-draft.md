# When Does a Recompete Really Start?

### The end date on a federal contract is a good clock three months out. A year out, it is wrong by five months.

**A Mindy research note, published by GovCon Giants AI, for small and mid-size federal contractors**
DRAFT 2026-12-07, not for publication. Gate: see "Before publishing" at the end.

---

## The short version

Every capture plan starts from one date: when the current contract ends. Public data shows it as the period of
performance end date, and most recompete lists (including the free ones) sort by it.

We tested that date against what actually happened. We took **82 federal contracts with a confirmed follow-on award**
and asked: on a given day before the follow-on started, what end date did the public record show, and how far off was
it?

- **90 days out, the end date is reliable.** 83% of follow-on contracts started within 90 days of it (median gap: 1 day).
- **180 days out, it starts to slip.** Median gap: 32 days late; 29% started more than 90 days after it.
- **365 days out, it is a poor clock.** Median gap: **154 days late**; 63% started more than 90 days after it.

The slip comes from extensions signed after the fact. It is largest when the **incumbent keeps the work**
(median 156 days late at a year), which fits the bridge-and-extend pattern contractors know well.

**What to do with it:** treat any end date more than six months out as the *earliest* the work could move, not when it
will. Plan the capture around a window that runs four to six months past it.

---

## How we measured it

1. **The contracts.** 82 contracts from the Mindy incumbent benchmark, each with a follow-on award confirmed by hand
   (same agency, same work, matched in USAspending). 60 were kept by the incumbent, 22 were lost.
2. **The end date as it stood.** For each contract we rebuilt its modification history (2,691 modifications) and, for
   each lead time, read the current end date on the last modification signed by that day. Hindsight removed: later
   extensions are not visible to the earlier date.
3. **The gap.** Follow-on start minus that end date. Positive means the work started later than the record said.
4. **Check.** The history comes from Mindy's awards warehouse. On the 43 contracts where we also downloaded USAspending's
   own award files, all 172 as-of end dates matched.

| Looking ahead | Median gap | Within 30 days | Within 90 days | Starts >90 days later | Incumbent kept | Incumbent lost |
|---|---|---|---|---|---|---|
| 0 days (hindsight) | 0 days | 67% | 78% | 9% | +1 | −29 |
| 90 days | +1 day | 51% | 83% | 10% | +1 | −14 |
| 180 days | +32 days | 38% | 66% | 29% | +48 | +1 |
| 365 days | +154 days | 20% | 35% | 63% | +156.5 | +108 |

Gaps are medians in days.

## Two more things the data shows

- **A new winner often starts early.** Looking back with full hindsight, when the incumbent lost, the new contract started a median of
  29 days *before* the old end date: phase-in periods and work split off early. If you are the incumbent, the real
  deadline is earlier than your end date.
- **The "potential" end date (all options) is worse, not better.** With hindsight, follow-ons started a median 10 days
  before it and 29% started more than 90 days before it. Options are often not exercised.

## Limits

82 hand-confirmed recompetes is not a random sample of all contracts; contracts without a clear follow-on are not in
it. Transactions are from FY2015 on. We did not measure how the potential end date moved over time. The data to do it is
public: USAspending's per-award transaction download keeps the potential end date on every modification (filled in
194 of the 324 award histories behind the forecast-quarter study's original sample, and changing from one modification
to the next in 104; reproducible with `docs/research/forecast-clock/potential_end_check.py check`). Measuring it
is still to do.

## Before publishing (internal, delete from the published version)
- [ ] Proven in Mindy: the recompete map and `get_expiring_contracts` show the widened window (or "likely extended")
      for end dates more than 6 months out, built and verified live.
- [ ] Re-run on a larger, random set from Mindy's own recompete data (target 500+ contracts) and confirm the
      direction holds; replace the numbers above with that run.
- [ ] Charts: gap distribution at each lead time; % within 90 days by lead time (kept vs lost).
- [ ] Eric's approval. Sources: GovCon-Bench ledger T6, `docs/benchmarks/runs/2026-12-07/timing-history/`.
