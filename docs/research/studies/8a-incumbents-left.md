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

## The "no 8(a) on the record" group (follow-up, 2026-12-19)

Re-run read-only on 2026-12-19 ([`explain-569.sql`](../8a-incumbents/explain-569.sql), results in
[`explain-569-results.md`](../8a-incumbents/explain-569-results.md)). The 12-month window moved forward, so the group is
now 560 contracts. The candidate explanations overlap, so they don't add up to 560:

| Signal | Contracts | Obligated |
|---|---|---|
| No detailed certification records stored (some still carry a certification label, such as WOSB) | 514 | $6.53B |
| Other certifications only (HUBZone, WOSB, SDVOSB...), no 8(a) | 46 | $0.11B |
| Order under a larger vehicle | 178 | $4.52B |
| SAM.gov says the firm is not small for the contract's industry code | 144 | $4.40B |
| Name looks like a joint venture | 22 | $0.16B |
| Award started before 2021 | 12 | $0.34B |
| 8(a) tag comes only from Mindy's enrichment | 0 | none |
| None of the five signals above | 285 | $1.30B |

What this says, and what it doesn't:

- **By dollars, most of the group has a plain explanation:** vehicle orders and firms SAM.gov now calls not small. The
  dollars are concentrated in a few orders from the Centers for Medicare and Medicaid Services: $3.12B of the group sits
  in CMS orders among the 15 largest vehicles, including two orders ($1.34B) with no parent vehicle recorded.
- **By count, half has no simple explanation.** 285 contracts ($1.30B) show none of the five signals.
- **Mindy's enrichment isn't the source.** No contract is in the group only because of an 8(a) tag Mindy added.
- **"Left 8(a) long ago" doesn't explain much.** Our copy holds dated 8(a) records that ended from 2022 on (about 950
  firms ended 2022-2025) but almost none that ended before 2021. Only 12 of the 560 awards started before 2021, so most
  were awarded at a time when an 8(a) firm would normally still show a dated record. The likelier explanations, none yet
  proven, are an 8(a) tag that belongs to the vehicle or a miscoded set-aside on the award, or a certification held under
  a different company ID (joint ventures, acquisitions).
- **Not yet hand-checked.** The 20-row sample in the results file is drawn for a check on live SAM.gov and SBA's
  certification search. Until that is done, treat this group as "explanation unknown", not "never 8(a)".

**What to do with it:** an 8(a) tag on an order doesn't tell you the incumbent's status. Check the incumbent on SAM.gov
and read the vehicle's set-aside before treating one of these as an 8(a) opening.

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
- Hand-check the 20-row sample of the "no 8(a) on the record" group (now 560) on live SAM.gov and SBA's certification search, to tell "tag belongs to the vehicle or is miscoded" from "certification under another company ID".
