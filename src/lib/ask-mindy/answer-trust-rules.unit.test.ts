/** Eric's day-plan answer rules (2026-11-28): date kinds, thin results in the lag window, channels no platform sees. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ANSWER_TRUST_RULES, DATE_KIND_RULES, LAG_WINDOW_RULES, UNSEEN_CHANNELS_RULES, TEAMING_RULES, AMOUNT_RULES, COUNT_RULES } from './answer-trust-rules';
import { COMPETITION_ANSWER_RULES } from './competition-playbook';
import { RESEARCH_INSTRUCTIONS } from './research-mode';
import { NO_DATA_DATES, DEFENSE_LAG_LINE } from './outreach-rules';
import { CURRENT_END_LABEL } from '@/lib/recompete/current-end-label';

describe('a. date kinds', () => {
  it('a contract end is not a recompete date; a forecast is the agency plan, not a solicitation', () => {
    expect(DATE_KIND_RULES).toMatch(/every date in an answer says what kind of date it is/);
    expect(DATE_KIND_RULES).toMatch(/Contract end date .* It is NOT a recompete or release date/);
    expect(DATE_KIND_RULES).toMatch(/Forecast date: the agency's planned quarter or date .* \(a plan, not a solicitation; plans move\)/);
    expect(DATE_KIND_RULES).toMatch(/Never write that something "comes out on", "is released on" or "opens on" a contract end date or a forecast date/);
  });
});

describe('a2. the period-of-performance end uses the tools\' label, not "contract ends"', () => {
  it('DATE_KIND_RULES carries CURRENT_END_LABEL (one source, cannot drift) and never says "the current contract ends"', () => {
    expect(DATE_KIND_RULES).toContain(`"${CURRENT_END_LABEL} <date>"`);
    expect(DATE_KIND_RULES).not.toContain('the current contract ends');
    // The not-a-re-bid-date meaning and the options caveat stay.
    expect(DATE_KIND_RULES).toMatch(/It is NOT a recompete or release date/);
    expect(DATE_KIND_RULES).toMatch(/not necessarily the end of the contract: options can run later/);
  });
});

describe('b. thin results inside the reporting lag', () => {
  it('"not yet published", never "no award was made"; reuse lag_note; the Defense line carries its source', () => {
    // a window inside the delay is not proof an award exists: always hedge, never assert (Codex on #2648)
    expect(LAG_WINDOW_RULES).toMatch(/say recent awards "may not be published yet", never "no award was made", "they stopped buying" or "no activity"\. A window inside the delay is not proof an award exists: never assert awards "are not yet published"\./);
    expect(LAG_WINDOW_RULES).toMatch(/Use _meta.lag.text \(source and rule, no date\) in plain words/);
    // One wording, one source: the shared DEFENSE_LAG_LINE (#2582), never a second constant.
    expect(LAG_WINDOW_RULES).toContain(`use exactly: "${DEFENSE_LAG_LINE}"`);
    expect(NO_DATA_DATES.replace(/'\s*\+\s*'/g, '')).toContain(DEFENSE_LAG_LINE);
  });
  it('no freshness dates', () => {
    expect(LAG_WINDOW_RULES).toMatch(/No data-freshness dates/);
    expect(ANSWER_TRUST_RULES).not.toMatch(/\bas of \d|data through \d/i);
  });
});

describe('c. channels no platform can see: honest, with where to go instead', () => {
  it('names each channel with why and where to go; never a Mindy gap or invented coverage', () => {
    expect(UNSEEN_CHANNELS_RULES).toMatch(/say plainly that no platform \(Mindy or any other\) shows it, why, and where to go instead\. Never call it a Mindy gap, never offer a search for it and never invent coverage/);
    expect(UNSEEN_CHANNELS_RULES).toMatch(/GSA eBuy RFQs: only GSA Schedule \(MAS\) holders can see them\. Where to go: get on the relevant GSA Schedule, or team with a current schedule holder/);
    expect(UNSEEN_CHANNELS_RULES).toMatch(/Classified and intelligence community requirements: not published, by rule \(FAR 5\.202\(a\)\(1\)/);
    expect(UNSEEN_CHANNELS_RULES).toMatch(/Consortium-managed OTA solicitations: project calls go to consortium members only\. Where to go: join the consortium that runs that technology area, or team with a member\. To name one, call lookup_govcon_rules .*name only a consortium it returns, with its sponsor, and its site only when the lookup gives one \(site is not null\)\. When site is null, give no site link: send the customer to SAM\.gov and the sponsoring office\. If its use is not_currently_confirmed, never say it is issuing calls.*Never call a consortium dead or closed\./);
    // never an unconditional "with its sponsor and site" (Codex on #2683: ERDC/DATC have site:null)
    expect(UNSEEN_CHANNELS_RULES).not.toMatch(/with its sponsor and site\./);
    expect(UNSEEN_CHANNELS_RULES).toMatch(/Purchase-card micro-purchases: not posted anywhere, and generally not reported to federal award data one by one \(card spending reaches it only in aggregate\), so no platform lists them or who won them\./);
    expect(UNSEEN_CHANNELS_RULES).toMatch(/the buying office's small reported awards \(simplified acquisitions above the card level\) are the closest signal.*Never say award history shows card purchases\./);
    expect(UNSEEN_CHANNELS_RULES).not.toMatch(/award history shows what it buys small/);
  });
  it('lab/FFRDC subcontracts are not in award data (DOE labs via get_lab_supplier_info); NECO is never an active channel', () => {
    expect(UNSEEN_CHANNELS_RULES).toMatch(/National lab and FFRDC subcontracts: these do not appear in federal award or subaward data\. For how to sell to a DOE national lab, call get_lab_supplier_info and give its sourced portal, rules and office; for other FFRDCs, name a portal only when a source in the conversation gives it/);
    expect(UNSEEN_CHANNELS_RULES).toMatch(/NECO .* never cite it as an active place to find Navy solicitations/);
  });
});

describe('both engines carry the rules', () => {
  it('research instructions and the standard system prompt', () => {
    expect(RESEARCH_INSTRUCTIONS).toContain(ANSWER_TRUST_RULES);
    const route = readFileSync(join(process.cwd(), 'src/app/api/app/chat/route.ts'), 'utf8');
    expect(route).toMatch(/\+ `\\n\\n\$\{COMPETITION_AND_START_PLAYBOOK\}`\n\s*\/\/ Date kinds[^\n]*\n\s*\+ `\\n\\n\$\{ANSWER_TRUST_RULES\}`/);
  });
});

describe('production re-check fixes (2026-11-28)', () => {
  it('1. options on EVERY contract row, lists and tables too', () => {
    expect(COMPETITION_ANSWER_RULES).toMatch(/"current period ends <date>; options can run to <date>"\. This applies to EVERY contract row you mention, in lists and tables too, not only the top pick/);
  });
  it('2. tense: a date today or later is "ends", never "ended"', () => {
    expect(DATE_KIND_RULES).toMatch(/compare every date with today's date .* A date today or later is "ends <date>" \/ "is due <date>"; only a date before today "ended" \/ "was due"\. Never say a contract "ended" on today's date or a future date/);
  });
  it('3a. a certification is named only if CURRENT; an expired 8(a)/HUBZone says expired; no expiry returned = "per SAM registration"', () => {
    expect(TEAMING_RULES).toMatch(/name a certification only when the record shows it CURRENT today \(lookup_sam_entity certification status "active", exit_date absent or today or later\)/);
    expect(TEAMING_RULES).toMatch(/An 8\(a\) or HUBZone whose exit_date is before today is "8\(a\) status expired <date>", never presented as 8\(a\)/);
    expect(TEAMING_RULES).toMatch(/When no status or exit date is returned, say "per SAM registration" and do not assert it is current/);
  });
  it('3b. never "SBA-certified" without an SBA certification; self-certified WOSB/VOSB says so', () => {
    expect(TEAMING_RULES).toMatch(/Never say "SBA-certified" unless the record shows an SBA certification/);
    // SBA certifies WOSB/EDWOSB (since 2020) and SDVOSB/VOSB (VetCert, since 2023): "self-certified" is wrong today.
    expect(TEAMING_RULES).toMatch(/a WOSB, EDWOSB, SDVOSB or VOSB status is "listed in SAM as <type>; SBA certification not confirmed here" \(SBA certifies all four today\), never "self-certified"/);
    expect(ANSWER_TRUST_RULES.replace(/never "self-certified"/g, '')).not.toMatch(/self-certified/i);
  });
  it('3c. "counts toward your <group> share" only with a set-aside award or a reported subcontracting goal', () => {
    expect(TEAMING_RULES).toMatch(/never say "my work counts toward your <group> share" .* unless the cited award was set aside for that group or the prime has a reported subcontracting goal for it\. Otherwise pitch on capability and past work/);
  });
  it('3d. GSA Schedule holder lists are not in Mindy; award-history firms are labelled as such', () => {
    expect(TEAMING_RULES).toMatch(/schedule-holder lists \(who holds which SIN\) are not in Mindy yet: say so plainly\. Firms with relevant awards may still be named, labelled as award history, never as schedule holders/);
  });
  it('3e. amounts are quoted exactly; rounding only with "about", never up', () => {
    expect(AMOUNT_RULES).toMatch(/quote the cited row's dollar amount exactly\. If you round, say "about" and never round up/);
    expect(AMOUNT_RULES).toMatch(/never "\$49,000" or "about \$42,000"/);
  });
  it('4. fair opportunity: a competed vehicle whose order was issued without competition among holders says so (#2593 fields)', () => {
    expect(COMPETITION_ANSWER_RULES).toMatch(/when a row's competition\.order_competed_among_holders is false.* say "competed vehicle; this order was issued without competition among holders \(exception: <order_fair_opportunity>\)", quoting order_fair_opportunity verbatim/);
    expect(COMPETITION_ANSWER_RULES).toMatch(/Never call such an order competed or low-competition, or count it as one offer\. order_competed_among_holders null means NOT REPORTED, never false/);
  });
  it('5a. certifications from market lists (assess_market_depth) are asserted; certificationStatus when present; wins_set_asides is work won (Agent 3 correction)', () => {
    expect(TEAMING_RULES).toMatch(/assess_market_depth businesses\[\]\.certifications are ASSERTED \("has or had"\) and can include an expired 8\(a\) or HUBZone: say "listed in SAM, not confirmed current"/);
    expect(TEAMING_RULES).toMatch(/When businesses\[\]\.certificationStatus is returned, use its status \(current, expired, unknown, not_confirmed; an older self_certified value means the same as not_confirmed\) and expires_on: an expired program is "<program> expired <date>", never presented as held; not_confirmed is "listed in SAM as <type>; SBA certification not confirmed here"/);
    expect(TEAMING_RULES).toMatch(/find_capable_contractors wins_set_asides is set-aside work WON, not a certification held; search_contractors returns no certifications/);
    expect(TEAMING_RULES).toMatch(/The per-firm source of truth is lookup_sam_entity certification_status\[\] \(status active, exit_date not past\)/);
    expect(TEAMING_RULES).not.toMatch(/search_contractors and find_capable_contractors return certifications/);
    expect(TEAMING_RULES).toMatch(/never for WOSB, SDVOSB or VOSB from a market list/);
  });
  it('5b. counts: "showing N of TOTAL"; the shown count is never the total; a full page without a total says there may be more', () => {
    // #2601 fields (Agent 3): total, showing, truncated, stage_counts, active_total, completed_total, count_note.
    expect(COUNT_RULES).toMatch(/state totals only from total, active_total, completed_total and stage_counts \(all pursuits in scope\), and follow count_note/);
    expect(COUNT_RULES).toMatch(/count and showing are the items returned, never the total\. total null means it could not be counted: state no total/);
    expect(COUNT_RULES).toMatch(/when it returns a total larger than the items shown, say "showing <shown> of <total>"; never present the number shown as the total/);
    expect(ANSWER_TRUST_RULES).toContain(COUNT_RULES);
  });
  it('the new blocks ride in ANSWER_TRUST_RULES (both engines)', () => {
    expect(ANSWER_TRUST_RULES).toContain(TEAMING_RULES);
    expect(ANSWER_TRUST_RULES).toContain(AMOUNT_RULES);
    expect(RESEARCH_INSTRUCTIONS).toContain(TEAMING_RULES);
  });
});

describe('deadline conflicts (29 Palms, N6247327R0011, 2026-11-28)', () => {
  it('a conflict states the record deadline first, then the other date to confirm; never "not established"', () => {
    expect(DATE_KIND_RULES).toMatch(/when lookup_solicitation returns deadline_conflict true, the deadline is still ESTABLISHED\. State response_deadline from the record \("responses due <date>"\)/);
    expect(DATE_KIND_RULES).toMatch(/for deadline_conflict_reasons lot_due_dates, "the notice text also mentions <lot_deadlines date> \(<lot>\); confirm on SAM\.gov"/);
    expect(DATE_KIND_RULES).toMatch(/for sibling_notices, "another version of this notice lists <date>; confirm on SAM\.gov"/);
    expect(DATE_KIND_RULES).toMatch(/A deadline conflict is never "not established"; only a null response_deadline is/);
  });
  it('the field names match lookup_solicitation', () => {
    const src = readFileSync(join(process.cwd(), 'src/lib/sam/lookup-solicitation.ts'), 'utf8');
    for (const f of ['response_deadline: string | null;', 'deadline_conflict: boolean;', 'deadline_conflict_reasons: DeadlineConflictReason[];', 'lot_deadlines: LotDeadline[];']) expect(src).toContain(f);
    const ids = readFileSync(join(process.cwd(), 'src/lib/sam/notice-identity.ts'), 'utf8');
    expect(ids).toContain("export type DeadlineConflictReason = 'sibling_notices' | 'lot_due_dates';");
  });
});
