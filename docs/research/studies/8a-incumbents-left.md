# 8(a) contracts coming back where the incumbent has left 8(a)

*Mindy Institute study 9. Draft, 2026-12-14. Not yet reviewed for publication.*

## What to do differently

**If you are a current 8(a) firm:**

1. **Check the incumbent's 8(a) exit date on SAM.gov, not just the set-aside on the old award.** In our count, 536 of the 2,482 8(a) contracts reaching their current end date in the next 12 months are held by an incumbent whose 8(a) certification has already ended.
2. **Start on those early.** SBA's rules generally keep a follow-on requirement in the 8(a) program unless SBA agrees to release it (13 CFR 124.504(d)). A firm that has left the program can't win a new 8(a) award, so if the follow-on stays 8(a), the incumbent is out and the work goes to another 8(a) firm.
3. **Treat orders under a vehicle separately.** 115 of the 536 are orders under a larger contract vehicle. Whether the incumbent can keep competing for orders there can turn on the firm's status when the vehicle was awarded, so read the vehicle's terms before counting them as openings.
4. **Ask whether the contract ends or gets extended.** The public data we used doesn't reliably carry remaining option years, so "ends within 12 months" means the current end date, not a confirmed recompete.

**If you are the incumbent whose 8(a) ended:** plan the follow-on now. Your options are teaming with or subcontracting to a current 8(a) firm, or asking whether the agency will seek release to another set-aside you qualify for. The decision is the agency's and SBA's, not yours.

## What we found

Read-only count on 2026-12-14 of the recompetes Mindy serves that are tagged 8(a) and whose current period of performance ends within 12 months. The incumbent's status comes from Mindy's copy of SAM.gov registrations, using the certification exit date.

| Incumbent status | Contracts | Incumbents | Obligated |
|---|---|---|---|
| Still 8(a) | 1,339 | 740 | $7.11B |
| 8(a) ended | 536 | 294 | $2.53B |
| 8(a) label only, no dated record | 37 | 18 | $0.13B |
| No 8(a) on the record | 569 | 335 | $6.70B |
| Not in our SAM.gov copy | 1 | 1 | under $1M |
| **All** | **2,482** | **1,388** | **$16.46B** |

Of the 536 "8(a) ended", 421 are standalone contracts ($1.91B, 242 incumbents) and 115 are orders under a vehicle.

This total is a floor: about a third of recompetes carry no set-aside tag at all, so some 8(a) contracts aren't counted.

## How sure we are

We checked 16 sample incumbents against live SAM.gov.

- **The 8(a) claim held.** Of 10 sampled contracts marked "8(a) ended", live SAM.gov shows the incumbent as not currently 8(a) in all 10. In 6, the exit date matches ours exactly. In the other 4, live SAM.gov lists no 8(a) certification at all, so the exit date can't be confirmed, but the firm isn't 8(a) now. Ten is a small sample: it supports "almost all", not an exact rate.
- **"Label only" is a gap in our copy, not a finding.** All 6 sampled label-only firms have a dated 8(a) record in live SAM.gov: 3 are current and 3 have ended. Mindy's stored certification dates aren't refreshed by the regular syncs, and these 37 contracts are where that shows.
- **Size and registration from our copy are not reliable enough to publish.** In 5 of the 16 sampled companies, live SAM.gov disagreed with our copy on size or registration. Two had renewed their registration since our copy was taken, and the size answers differed for the contract's industry code. Any per-contract claim about size or registration needs a live check.

## Method

- Query: [`docs/research/8a-incumbents/count.sql`](../8a-incumbents/count.sql), version 2.1, after two independent reviews. It runs read-only inside `BEGIN READ ONLY ... ROLLBACK`.
- Results: [`docs/research/8a-incumbents/results.md`](../8a-incumbents/results.md) (59 summary rows and the 20-row sample).
- Hand check: Mindy's live SAM.gov lookup, one call per company. SBA's own certification search was not reachable from the session that did the check.
- Unknowns are never counted as "still 8(a)".

## What's left

- Refresh Mindy's stored certification dates from SAM.gov, so "label only" goes away and size and registration are current (data fix, not part of the study).
- A larger hand check of the 421 standalone contracts before any per-contract list is sold or published.
- Explain the 569 "no 8(a) on the record". About $4.57B of it is orders under vehicles, where the 8(a) tag may belong to the vehicle rather than the firm.
