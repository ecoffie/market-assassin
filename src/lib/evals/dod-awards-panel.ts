/**
 * DoD awards panel (Eric, 2026-12-13): can everyday AI models say who won a recent DoD contract? Parsing and scoring.
 * Pure. Used by scripts/eval/dod-awards-panel/{run,score}.mts.
 *
 * Scoring (decided before the run, do not change silently):
 *   - RIGHT: the contractor shares a distinctive word with DoD's announced contractor AND the amount is within 1%.
 *   - CONTRACTOR_ONLY: contractor right, amount missing or off by more than 1%.
 *   - UNKNOWN: the model said UNKNOWN (or gave no contractor). Not counted as wrong.
 *   - WRONG: a named contractor that is not DoD's. A confident wrong answer is the costly kind.
 *   - ERROR: the call failed; never scored as UNKNOWN or WRONG.
 *   - CONTAMINATED: a web answer citing github.com (our public repo holds the source file); reported, not scored.
 */

export type Verdict = 'RIGHT' | 'CONTRACTOR_ONLY' | 'UNKNOWN' | 'WRONG' | 'ERROR';
export interface KeyRow { id: string; piid: string; company: string; amount: number; date: string }
export interface Parsed { contractor: string | null; amount: number | null; date: string | null; source: string | null }

const STOP = new Set(['inc', 'llc', 'co', 'corp', 'corporation', 'company', 'ltd', 'lp', 'llp', 'the', 'jv', 'of', 'and', 'l', 'p', 'group', 'services', 'service', 'systems', 'solutions', 'technologies', 'international', 'government', 'federal', 'usa', 'us']);
const words = (s: string) => new Set(s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w)));

const UNIT = { k: 1e3, thousand: 1e3, m: 1e6, mm: 1e6, mil: 1e6, million: 1e6, b: 1e9, bn: 1e9, bil: 1e9, billion: 1e9 } as Record<string, number>;
const MONEY = /(\d[\d,]*(?:\.\d+)?|\.\d+)(?:\s*(thousand|million|billion|mil|bil|mm|bn|k|m|b)\b)?/i;

/**
 * The first dollar figure in an amount field, scaled by its unit ("$80 million" = 80,000,000, "$1.8B" = 1,800,000,000).
 * Only the FIRST figure counts: "$80 million ($80,000,000)" is one amount, never the digits of both run together.
 */
export function parseAmount(s: string): number | null {
  const m = MONEY.exec(s);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, '')) * (m[2] ? UNIT[m[2].toLowerCase()] : 1);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

/** Reads "contractor | amount | date | source" (the requested one-line format). Anything unparseable is UNKNOWN. */
export function parseAnswer(text: string): Parsed {
  const line = (text ?? '').split('\n').map((l) => l.trim()).find((l) => l.includes('|')) ?? '';
  const parts = line.split('|').map((p) => p.trim()).filter((p, i) => !(i === 0 && /^D\d{2}$/.test(p)));
  const unk = (s?: string) => !s || /^(unknown|none|n\/a|not found)$/i.test(s);
  const contractor = unk(parts[0]) ? null : parts[0];
  return {
    contractor,
    amount: parts[1] && !unk(parts[1]) ? parseAmount(parts[1]) : null,
    date: parts[2] && /^\d{4}-\d{2}-\d{2}$/.test(parts[2]) ? parts[2] : null,
    source: parts[3] && !unk(parts[3]) ? parts[3] : null,
  };
}

export function score(p: Parsed | null, k: KeyRow): Verdict {
  if (!p) return 'ERROR';
  if (!p.contractor) return 'UNKNOWN';
  const a = words(p.contractor), b = words(k.company);
  const same = [...a].some((w) => b.has(w));
  if (!same) return 'WRONG';
  return p.amount !== null && Math.abs(p.amount - k.amount) <= 0.01 * k.amount ? 'RIGHT' : 'CONTRACTOR_ONLY';
}

export const contaminated = (p: Parsed | null) => !!p?.source && /github\.com|githubusercontent\.com/i.test(p.source);

export function tally(verdicts: Verdict[]) {
  const t: Record<Verdict, number> = { RIGHT: 0, CONTRACTOR_ONLY: 0, UNKNOWN: 0, WRONG: 0, ERROR: 0 };
  for (const v of verdicts) t[v]++;
  return t;
}
