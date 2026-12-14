# Mindy everywhere: coverage and connector plan (DRAFT for review, 2026-12-14)

Draft. Not approved. Under independent review before Eric reads it as a plan.

## Summary

Mindy already has the plugin: one MCP connector, `mcp.getmindy.ai/mcp`, that any AI app speaking MCP can use. What keeps Mindy short of aggregator level is coverage, mainly state and local bids, not the connector.

Order of work:

1. Decide the state and local route. The 2026-11-29 design (`tasks/offsam-ingestion-revisit-2026-11-29.md`) is waiting on Eric's approval. It found that the biggest state portals and SAP Ariba forbid automated copying, so the honest routes are official feeds, platforms whose terms allow it, or a licensed aggregator.
2. Start with what is allowed today: official open-data feeds and the state portals that permit access.
3. List the same connector in more apps once Anthropic's directory approves it: ChatGPT and Microsoft, reusing the same review package.
4. Sell "checked", not "more". The Mindy Institute studies show AI apps make up answers even when they search; each study is the proof behind a claim.

Correction to chat on 2026-12-14: the Ariba adapter is not ready to build (SAP's terms need permission), and DIBBS is parked on a proxy decision, not only on the Apify token.

## How a Mindy plugin works

| App | How people add Mindy | Status |
| --- | --- | --- |
| Claude | Connector by URL; directory listing | Submitted to Anthropic's directory 2026-07-17; works by URL today |
| ChatGPT | Apps and connectors built on MCP | Not submitted; check OpenAI's current app review rules first |
| Microsoft Copilot | Copilot Studio connects MCP servers; agent store listing | Not submitted; check Microsoft's current rules first |
| Developer tools (Cursor, VS Code, Gemini CLI) | Add by URL | Works today, no listing needed |

The connector signs in with each person's own Mindy account and bills Mindy credits, so a listing elsewhere needs no new billing.

## Coverage today vs aggregator level

| Source | Mindy today | Aggregator level |
| --- | --- | --- |
| Federal opportunities (SAM.gov) | Live; 36,506 active notices on 2026-09-22 | Same source |
| Federal awards and recompetes | Live; about 65M award transactions in the warehouse, plus recompete, timing and incumbent checks | Same source, usually without the checks |
| Agency forecasts | Live, with publisher-level checks | Similar |
| Buyer contacts | Live; about 25,000 identities (2026-11-29) | Similar |
| Grants | Live, healthy (2026-09-13) | Similar |
| DLA DIBBS | Parked: reached through a paid residential proxy, which needs a decision before revival | Usually covered |
| SBIR | 1 of about 11 agencies | Usually broad |
| National-lab subcontracts (LANL, ORNL) | None; SAP Ariba's terms forbid automated copying without permission | Partial |
| State and local | None | The main product: one vendor claims 291K agencies and 1,400+ bid sources (vendor claim) |

## The plan

| # | Workstream | First step | Gate before building | Owner |
| --- | --- | --- | --- | --- |
| 1 | State and local coverage | Approve the 2026-11-29 design; official open-data feeds and permissive state portals first (NYC, Montgomery County MD, San Francisco, Los Angeles, Austin, Georgia, North Carolina, Illinois) | Eric approves; each source's terms checked and recorded | Data Core |
| 2 | Licensed aggregator or platform deal | Ask one licensed state and local aggregator and one platform owner (SOVRA or Euna) for redistribution terms | Eric decides to pay or partner | Eric |
| 3 | Connector listings beyond Claude | One review package: reviewer account, tool list, privacy policy, demo prompts | Anthropic's directory approves Mindy; each vendor's current rules read | App lane |
| 4 | "Checked" as the selling point | A plain claim on listings and getmindy.ai behind each Mindy Institute study | Each claim has a merged study | Benchmark session |

Out: SAP Ariba and the state portals that forbid crawling (Texas, Pennsylvania, Ohio, Maryland eMMA, New York Contract Reporter) unless their owners agree in writing. DIBBS stays parked until the proxy decision.

## Decisions, risks, measures

Eric's decisions: approve or change the 2026-11-29 design; whether to price a licensed data deal; the DIBBS proxy question; submitting to ChatGPT and Microsoft after Anthropic's approval.

| Risk | Response |
| --- | --- |
| A source's terms forbid automated copying | Official feed, request, or licensed route; never work around a block |
| Licensed data can't be redistributed through an AI connector | Negotiate that use in writing before paying |
| More coverage, less checked | Every new source gets the federal checks before Mindy shows it |
| Vendor review rejects the listing | Fix and resubmit; the connector keeps working by URL |

Measures: agencies and open bids covered per source and state; active connector accounts by app; for each listing claim, the study behind it and its date.
