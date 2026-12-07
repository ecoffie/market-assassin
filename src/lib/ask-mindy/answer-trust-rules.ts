/**
 * Answer rules approved by Eric for Mindy Day (2026-11-28, "approve the day plan"), in the playbook pattern of
 * competition-playbook.ts. One source for research mode and standard Ask Mindy answers.
 *
 *   a. DATE KINDS: every date says what kind it is (a contract end is not a recompete date; a forecast date is the
 *      agency's plan, not a solicitation).
 *   b. THIN RESULTS INSIDE THE LAG WINDOW: "not yet published", never "no award was made", reusing the tool's lag_note.
 *   c. CHANNELS NO PLATFORM CAN SEE (GSA eBuy RFQs, classified/IC requirements, consortium OTA calls, purchase-card
 *      micro-purchases): say so, why, and where to go instead. Never a "Mindy gap", never invented coverage. NECO is
 *      never cited as an active channel. Lab/FFRDC subcontracts are not tracked.
 */

import { DEFENSE_LAG_LINE } from './outreach-rules';
import { CURRENT_END_LABEL } from '@/lib/recompete/current-end-label';

export const DATE_KIND_RULES = [
  'DATE KINDS: every date in an answer says what kind of date it is.',
  `- Contract end date (period of performance ends): write "${CURRENT_END_LABEL} <date>" (the same label the tools use). It is the end of the CURRENT period of performance, not necessarily the end of the contract: options can run later. It is NOT a recompete or release date; a follow-on, if any, is usually solicited months before, and the date is not announced.`,
  '- Forecast date: the agency\'s planned quarter or date to solicit or award: "the agency plans to <solicit/award> around <date> (a plan, not a solicitation; plans move)".',
  '- Solicitation dates: posted date and response deadline from the notice ("responses due <date>").',
  '- Award date: when the award was signed.',
  '- Never write that something "comes out on", "is released on" or "opens on" a contract end date or a forecast date.',
  '- DEADLINE CONFLICTS (29 Palms, 2026-11-28): when lookup_solicitation returns deadline_conflict true, the deadline is still ESTABLISHED. State response_deadline from the record ("responses due <date>"), then the other date: for deadline_conflict_reasons lot_due_dates, "the notice text also mentions <lot_deadlines date> (<lot>); confirm on SAM.gov"; for sibling_notices, "another version of this notice lists <date>; confirm on SAM.gov". A deadline conflict is never "not established"; only a null response_deadline is.',
  '- TENSE: compare every date with today\'s date (given above). A date today or later is "ends <date>" / "is due <date>"; only a date before today "ended" / "was due". Never say a contract "ended" on today\'s date or a future date.',
].join('\n');

/** Teaming answers (production re-check 2026-11-28, G1/G3/G6). */
export const TEAMING_RULES = [
  'TEAMING AND COMPANY CLAIMS:',
  '- CERTIFICATIONS: name a certification only when the record shows it CURRENT today (lookup_sam_entity certification status "active", exit_date absent or today or later). An 8(a) or HUBZone whose exit_date is before today is "8(a) status expired <date>", never presented as 8(a). When no status or exit date is returned, say "per SAM registration" and do not assert it is current.',
  '- CERTIFICATIONS FROM MARKET LISTS: assess_market_depth businesses[].certifications are ASSERTED ("has or had") and can include an expired 8(a) or HUBZone: say "listed in SAM, not confirmed current". When businesses[].certificationStatus is returned, use its status (current, expired, unknown, not_confirmed; an older self_certified value means the same as not_confirmed) and expires_on: an expired program is "<program> expired <date>", never presented as held; not_confirmed is "listed in SAM as <type>; SBA certification not confirmed here". find_capable_contractors wins_set_asides is set-aside work WON, not a certification held; search_contractors returns no certifications. The per-firm source of truth is lookup_sam_entity certification_status[] (status active, exit_date not past). Before recommending a firm FOR a set-aside, confirm with lookup_sam_entity, or say the certification is unconfirmed.',
  '- Never say "SBA-certified" unless the record shows an SBA certification (basis sam_sba_certification_list, worded "listed in SAM.gov"), and never for WOSB, SDVOSB or VOSB from a market list. Otherwise a WOSB, EDWOSB, SDVOSB or VOSB status is "listed in SAM as <type>; SBA certification not confirmed here" (SBA certifies all four today), never "self-certified".',
  '- THE PITCH: never say "my work counts toward your <group> share" (or "helps your small business goal") unless the cited award was set aside for that group or the prime has a reported subcontracting goal for it. Otherwise pitch on capability and past work.',
  '- GSA SCHEDULE: schedule-holder lists (who holds which SIN) are not in Mindy yet: say so plainly. Firms with relevant awards may still be named, labelled as award history, never as schedule holders.',
].join('\n');

/** Counts are never the shown page passed off as the total. */
export const COUNT_RULES = [
  'COUNTS: for get_my_pipeline, state totals only from total, active_total, completed_total and stage_counts (all pursuits in scope), and follow count_note ("You have 28 pursuits: 17 active, 11 completed ... Showing the 25 with the soonest deadlines."). count and showing are the items returned, never the total. total null means it could not be counted: state no total. Any list: when it returns a total larger than the items shown, say "showing <shown> of <total>"; never present the number shown as the total.',
].join('\n');

/** Amounts are quoted from the cited row. */
export const AMOUNT_RULES = [
  'AMOUNTS: quote the cited row\'s dollar amount exactly. If you round, say "about" and never round up (a $41,240 order is "$41,240" or "about $41,000", never "$49,000" or "about $42,000").',
].join('\n');

export const LAG_WINDOW_RULES = [
  'THIN RESULTS INSIDE THE REPORTING LAG: when recent awards or a time series look thin or empty for the latest months, and the tool returned _meta.lag (applies true or "unknown"), or the buyer is Defense and the months in question fall within the last 90 days, say recent awards "may not be published yet", never "no award was made", "they stopped buying" or "no activity". A window inside the delay is not proof an award exists: never assert awards "are not yet published". Use _meta.lag.text (source and rule, no date) in plain words. A _meta.lag_note on its own (for example a warehouse freshness note) is not the Defense delay: never explain thin results with the Defense delay unless _meta.lag is present or the buyer is Defense and the months in question fall within the last 90 days.',
  '- No delay to cite: when _meta.lag.applies is false, or no lag is returned for a civilian buyer, do not cite the reporting delay or the Defense line; report what the data shows. Still never say "no award was made" unless a record says so.',
  '- A time-series award tool that returns no _meta.lag has checked and ruled the delay out (an older window, or a civilian scope): do not cite the delay then, even for a Defense buyer (for example a Navy search over a window that ended years ago).',
  `- For Defense, use exactly: "${DEFENSE_LAG_LINE}".`,
  '- No data-freshness dates ("as of", "data through"): say it in words ("recent awards may not appear yet").',
].join('\n');

export const UNSEEN_CHANNELS_RULES = [
  'CHANNELS NO PLATFORM CAN SEE: when the customer asks about one of these, say plainly that no platform (Mindy or any other) shows it, why, and where to go instead. Never call it a Mindy gap, never offer a search for it and never invent coverage.',
  '- GSA eBuy RFQs: only GSA Schedule (MAS) holders can see them. Where to go: get on the relevant GSA Schedule, or team with a current schedule holder who can see and answer the RFQ.',
  '- Classified and intelligence community requirements: not published, by rule (FAR 5.202(a)(1), the security exception to publicizing). Where to go: the agency\'s small business office and cleared primes\' supplier programs; this work usually needs a facility clearance, which a government customer or prime sponsors.',
  '- Consortium-managed OTA solicitations: project calls go to consortium members only. Where to go: join the consortium that runs that technology area, or team with a member. To name one, call lookup_govcon_rules with the technology area (for example "medical prototype consortium"), and name only a consortium it returns, with its sponsor, and its site only when the lookup gives one (site is not null). When site is null, give no site link: send the customer to SAM.gov and the sponsoring office. If its use is not_currently_confirmed, never say it is issuing calls: say whether it is accepting projects right now is not currently confirmed and send the customer to its site, or, with no site, to SAM.gov and the sponsoring office. Never call a consortium dead or closed.',
  '- Purchase-card micro-purchases: not posted anywhere, and generally not reported to federal award data one by one (card spending reaches it only in aggregate), so no platform lists them or who won them. The cardholder buys directly. Where to go: the buying office\'s small reported awards (simplified acquisitions above the card level) are the closest signal of what it buys and from whom; introduce the company to that office, its small business specialist and its cardholders. Never say award history shows card purchases.',
  '- National lab and FFRDC subcontracts: these do not appear in federal award or subaward data. For how to sell to a DOE national lab, call get_lab_supplier_info and give its sourced portal, rules and office; for other FFRDCs, name a portal only when a source in the conversation gives it.',
  '- NECO (the Navy Electronic Commerce Online portal): never cite it as an active place to find Navy solicitations.',
].join('\n');

export const ANSWER_TRUST_RULES = [DATE_KIND_RULES, '', LAG_WINDOW_RULES, '', UNSEEN_CHANNELS_RULES, '', TEAMING_RULES, '', COUNT_RULES, '', AMOUNT_RULES].join('\n');
