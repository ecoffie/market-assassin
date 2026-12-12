/**
 * Every date in a generated weekly briefing must trace to the data the model was given (#3278 eval, 2026-12-12:
 * weekly briefings on gpt-4o-mini invented dates in production; only 24 of 67 full dates were in the data, while the
 * prompt's own example showed "March 30, 2026" / "April 15, 2026" / "Q2 2026"). Model-agnostic and deterministic:
 *   - a key date whose date is not in the input is DROPPED (a key date that is wrong is worse than a missing one);
 *   - a date inside free text that is not in the input is REPLACED with "(date not in source data)";
 *   - a key date with no recognisable date ("TBD") and dates the system supplies (today, the week of) are kept.
 * Dates are compared as calendar keys (YYYY-MM-DD, or Qn-YYYY for quarters), so "2026-09-30" in the data grounds
 * "September 30, 2026" in the answer. Pure.
 */

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11,
  dec: 12, december: 12,
};
const MONTH_RE = '(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?';

const PATTERNS: Array<{ re: RegExp; key: (m: RegExpExecArray) => string | null }> = [
  // 2026-03-30 (optionally followed by a time)
  { re: /\b(\d{4})-(\d{2})-(\d{2})(?:T[\d:.]+Z?)?\b/g, key: (m) => ymd(+m[1], +m[2], +m[3]) },
  // 3/30/2026
  { re: /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g, key: (m) => ymd(+m[3], +m[1], +m[2]) },
  // March 30, 2026 / Mar. 30 2026
  { re: new RegExp(`\\b${MONTH_RE}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'gi'), key: (m) => ymd(+m[3], MONTHS[m[1].toLowerCase().replace('.', '')], +m[2]) },
  // 30 March 2026
  { re: new RegExp(`\\b(\\d{1,2})\\s+${MONTH_RE},?\\s+(\\d{4})\\b`, 'gi'), key: (m) => ymd(+m[3], MONTHS[m[2].toLowerCase().replace('.', '')], +m[1]) },
  // Q2 2026 / Q3 FY2027 / Q3 FY 2027
  { re: /\bQ([1-4])\s+(?:FY\s?)?(\d{4})\b/gi, key: (m) => `Q${m[1]}-${m[2]}` },
];

function ymd(y: number, m: number | undefined, d: number): string | null {
  if (!m || m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2200) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Every date in the text, as calendar keys. */
export function dateKeys(text: string): Set<string> {
  const out = new Set<string>();
  for (const p of PATTERNS) {
    p.re.lastIndex = 0;
    for (let m = p.re.exec(text); m; m = p.re.exec(text)) {
      const k = p.key(m);
      if (k) out.add(k);
    }
  }
  return out;
}

const REDACTED = '(date not in source data)';

/** Replace every date in `text` whose key is not allowed. Returns the new text and how many were replaced. */
function redactText(text: string, allowed: Set<string>): { text: string; redacted: number } {
  let redacted = 0;
  let out = text;
  for (const p of PATTERNS) {
    out = out.replace(new RegExp(p.re.source, p.re.flags), (...args) => {
      const m = args.slice(0, -2) as unknown as RegExpExecArray;
      const k = p.key(m);
      if (!k || allowed.has(k)) return m[0];
      redacted += 1;
      return REDACTED;
    });
  }
  return { text: out, redacted };
}

type Obj = Record<string, unknown>;

function walk(v: unknown, allowed: Set<string>, counts: { redacted: number; dropped: number }): unknown {
  if (typeof v === 'string') {
    const r = redactText(v, allowed);
    counts.redacted += r.redacted;
    return r.text;
  }
  if (Array.isArray(v)) return v.map((x) => walk(x, allowed, counts));
  if (v && typeof v === 'object') {
    const o = v as Obj;
    const next: Obj = {};
    for (const [k, val] of Object.entries(o)) {
      if (k === 'keyDates' && Array.isArray(val)) {
        next[k] = val.filter((kd) => {
          const keys = dateKeys(String((kd as Obj)?.date ?? ''));
          const ok = [...keys].every((key) => allowed.has(key));
          if (!ok) counts.dropped += 1;
          return ok;
        }).map((kd) => walk(kd, allowed, counts));
      } else {
        next[k] = walk(val, allowed, counts);
      }
    }
    return next;
  }
  return v;
}

/**
 * Ground every date in `briefing` in `inputText` (what the model was given) plus `systemDates` (calendar keys the
 * system itself supplies, e.g. today and the week-of date).
 */
export function groundBriefingDates<T extends Obj>(briefing: T, inputText: string, systemDates: string[] = []): { briefing: T; dropped: number; redacted: number } {
  const allowed = new Set([...dateKeys(inputText), ...systemDates]);
  const counts = { redacted: 0, dropped: 0 };
  const out = walk(briefing, allowed, counts) as T;
  return { briefing: counts.dropped || counts.redacted ? out : briefing, dropped: counts.dropped, redacted: counts.redacted };
}
