/**
 * Study 5 v2 (docs/research/gao-protest-time/protocol-v2.md): pure decision rules. No IO.
 *
 * Given the protest dates and the incumbent contract's full action history (each action with the period-of-performance
 * current end date it set), decide YES / NO / NOT_AT_RISK / UNDECIDABLE exactly as registered.
 */
export const DAY = 86_400_000;
export type Outcome = 'YES' | 'NO' | 'NOT_AT_RISK' | 'UNDECIDABLE';
export type ExtensionType = 'option' | 'extension_mod' | 'bridge';

export interface Action {
  date: string; // action_date YYYY-MM-DD
  mod: string; // modification number ('0' for the base)
  end: string | null; // period_of_performance_current_end_date after this action
  actionType: string | null; // action_type_description, e.g. "EXERCISE AN OPTION"
  description: string;
}
export interface Bridge { piid: string; start: string; end: string | null }
export interface DecideInput {
  filing: string; // F
  decision: string; // D
  actions: Action[];
  historyComplete: boolean;
  bridge: Bridge | null; // a bridge award found per the protocol, or null when the search found none
  bridgeSearchOk: boolean; // false = the bridge search failed (then a NO cannot be concluded)
}
export interface Decision {
  outcome: Outcome;
  reason: string;
  e0: string | null;
  windowEnd: string;
  types: ExtensionType[];
  monthsAdded: number | null;
  /** YES only through option exercises (a scheduled option is not time bought by a protest). */
  optionOnly: boolean;
}

const t = (s: string) => Date.parse(`${s.slice(0, 10)}T00:00:00Z`);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const months = (fromMs: number, toMs: number) => Math.round(((toMs - fromMs) / DAY / 30.4375) * 10) / 10;
export const isOption = (a: Action) => /EXERCISE AN OPTION/i.test(a.actionType ?? '');

export function decide(i: DecideInput): Decision {
  const F = t(i.filing), D = t(i.decision), wEnd = D + 180 * DAY;
  const base = { windowEnd: iso(wEnd), types: [] as ExtensionType[], monthsAdded: null, optionOnly: false };
  if (!i.historyComplete) return { ...base, outcome: 'UNDECIDABLE', reason: 'transaction history unavailable or incomplete', e0: null };
  const acts = [...i.actions].sort((a, b) => t(a.date) - t(b.date) || a.mod.localeCompare(b.mod, 'en', { numeric: true }));
  if (!acts.length) return { ...base, outcome: 'UNDECIDABLE', reason: 'no actions in history', e0: null };

  // E0: the end date in force just before F (last action before F that carries an end date; else the base award's end,
  // as registered). Never a later action's end: inside the window that is the outcome, not the baseline.
  let e0: number | null = null;
  for (const a of acts) if (t(a.date) < F && a.end) e0 = t(a.end);
  if (e0 === null && acts[0].end) e0 = t(acts[0].end);
  if (e0 === null) return { ...base, outcome: 'UNDECIDABLE', reason: 'no end date before filing', e0: null };
  if (e0 > wEnd) return { ...base, outcome: 'NOT_AT_RISK', reason: `end date at filing ${iso(e0)} is after decision + 180 days`, e0: iso(e0) };

  // Walk the actions in W, comparing each action's end date with the end date in force before it.
  const types = new Set<ExtensionType>();
  let inForce = e0, maxEnd = e0;
  for (const a of acts) {
    const at = t(a.date);
    if (at < F) continue;
    if (at > wEnd) break;
    if (!a.end) return { ...base, outcome: 'UNDECIDABLE', reason: `action ${a.mod} on ${a.date} in the window has no end date`, e0: iso(e0) };
    const end = t(a.end);
    if (end > inForce) { types.add(isOption(a) ? 'option' : 'extension_mod'); maxEnd = Math.max(maxEnd, end); }
    inForce = end;
  }
  if (i.bridge) {
    types.add('bridge');
    if (i.bridge.end) maxEnd = Math.max(maxEnd, t(i.bridge.end));
  }
  if (types.size) {
    const ty = [...types];
    return {
      outcome: 'YES', reason: `extended in window: ${ty.join(', ')}`, e0: iso(e0), windowEnd: iso(wEnd), types: ty,
      monthsAdded: maxEnd > e0 ? months(e0, maxEnd) : null, optionOnly: ty.every((x) => x === 'option'),
    };
  }
  if (!i.bridgeSearchOk) return { ...base, outcome: 'UNDECIDABLE', reason: 'no extension in history, but the bridge-award search failed', e0: iso(e0) };
  return { ...base, outcome: 'NO', reason: 'full history read: no action in the window moved the end date later, and no bridge award', e0: iso(e0) };
}

/** The solicitation office code: first 6 letters/digits of the solicitation number (W91CRB-17-R-0001 -> W91CRB). */
export function officeCode(solicitation: string): string | null {
  const s = solicitation.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return s.length >= 8 ? s.slice(0, 6) : null;
}

/** Solicitation numbers named in a decision text, e.g. "request for proposals (RFP) No. W91CRB-17-R-0001". */
export function solicitationNumbers(text: string): string[] {
  const re = /\((?:RFP|RFQ|RFTOP|RFTOPs|IFB|TORP|TOR|RFI|FOPR|RFS|RFTP)\)\s*No\.?\s*([A-Z0-9][A-Z0-9-]{6,30}[A-Z0-9])/gi;
  const out: string[] = [];
  for (const m of text.matchAll(re)) if (!out.includes(m[1].toUpperCase())) out.push(m[1].toUpperCase());
  return out;
}

const MONTH = 'January|February|March|April|May|June|July|August|September|October|November|December';
/** A full filing date stated in the decision ("filed this protest ... on June 3, 2024"), or null. */
export function statedFilingDate(text: string): string | null {
  const re = new RegExp(`(?:filed|lodged)\\s+(?:this|its|the|a|their|his|her)?\\s*(?:initial\\s+|original\\s+)?protest[^.]{0,60}?\\bon\\s+((?:${MONTH})\\s+\\d{1,2},\\s+\\d{4})`, 'i');
  const m = text.match(re);
  if (!m) return null;
  const d = Date.parse(`${m[1]} UTC`);
  return Number.isFinite(d) ? iso(d) : null;
}
