/**
 * The Maps set-aside filter for the Forecast horizon (Coming soon).
 *
 * agency_forecasts.set_aside_type is FREE TEXT from each publisher: 61 distinct non-null spellings measured in
 * production on 2026-12-04 (job 7421462342 on #2688), e.g. "SDVOSB", "Set-aside - Service Disabled Veteran Owned
 * Small Business", "Set-Aside - Veteran", "Small Business Set Aside - Total", "Other Than Small Business".
 * There are no SAM codes to match, so the SAM code lists (setAsideFilterCodes) select nothing here.
 *
 * The filter must select exactly the rows the map PINS label with the chosen group (mapSetAside in map-data.ts,
 * which runs classifySetAside). That labeller is an ordered rule list, so each group below is its own patterns
 * AND NOT the patterns of every rule that wins before it. The same data drives the PostgREST expression and a JS
 * twin (matchesGroup); forecast-set-aside-filter.unit.test.ts proves the twin equals mapSetAside on every measured
 * value, so a filtered pin always carries the label of the box that was ticked.
 *
 * Patterns are ILIKE: % = any run, _ = any one character (PostgREST .or() values cannot hold parentheses, so
 * "8(a)" is matched as 8_a_), matched case-insensitively against the whole value.
 */

export type ForecastSetAsideGroup = 'SDVOSB' | 'VOSB' | 'VSB' | 'SB' | '8A' | 'WOSB' | 'HZ' | 'OTHER' | 'NONE';

/** Rules in the labeller's order of precedence. A value belongs to the FIRST rule it matches. */
const RULES: Array<{ group: ForecastSetAsideGroup; pats: string[]; notReserved?: true }> = [
  // mapSetAside: a "TBD" placeholder is the same as saying nothing (NONE, not stated).
  { group: 'NONE', pats: ['tbd', 'to be determined'] },
  // mapSetAside: exact SAM codes resolve through SET_GROUPS before the classifier.
  { group: 'VSB', pats: ['vsb'] },
  { group: 'SDVOSB', pats: ['sdvosbc', 'sdvosbs'] },
  { group: 'VOSB', pats: ['vsa', 'vss'] },
  { group: 'SB', pats: ['sba', 'sbp'] },
  { group: '8A', pats: ['8an'] },
  { group: 'WOSB', pats: ['wosbss', 'edwosbss'] },
  { group: 'HZ', pats: ['hzc', 'hzs'] },
  { group: 'OTHER', pats: ['isbee', 'bi', 'biciv', 'iee'] },
  // classifySetAside, in order.
  { group: 'NONE', notReserved: true, pats: ['none', 'no%set%aside%', '%unrestricted%', '%full%and%open%', '%full%open%', '%open%competition%', '%other%than%small%'] },
  { group: 'WOSB', pats: ['%wosb%', '%women%owned%'] },
  { group: 'SDVOSB', pats: ['%sdvosb%', '%service%disabled%'] },
  { group: 'HZ', pats: ['%hub%zone%', 'hz'] },
  { group: '8A', pats: ['%8a%', '%8_a_%', '%8 a%', '%8-a%'] },
  { group: 'OTHER', pats: ['%indian%small%business%', '%indian%economic%enterprise%', '%buy%indian%', '%emerging%small%business%'] },
  { group: 'VOSB', pats: ['vosb', '%veteran%'] },
  { group: 'SB', pats: ['sb', 'sb%total', 'sb%partial', '%smallbusiness%', '%small_business%', '%totalsmall%', '%total_small%'] },
];

/** Which pin groups each Maps set-aside FILTER key selects (the legacy SDVOSB key is frozen: SDVOSB+VOSB+VSB). */
const KEY_GROUPS: Record<string, ForecastSetAsideGroup[]> = {
  SDVOSB: ['SDVOSB', 'VOSB', 'VSB'],
  SDVOSB_ONLY: ['SDVOSB'],
  VOSB: ['VOSB'],
  VSB: ['VSB'],
  SB: ['SB'],
  '8A': ['8A'],
  WOSB: ['WOSB'],
  HZ: ['HZ'],
};

const COL = 'set_aside_type';
const esc = (p: string) => p.replace(/[,()]/g, ' ').replace(/\s+/g, ' ');

/** PostgREST condition for one group: (any of its rules) AND NOT (any rule that wins before it). */
function groupExpr(g: ForecastSetAsideGroup): string | null {
  const conds: string[] = [];
  RULES.forEach((r, i) => {
    if (r.group !== g) return;
    const own = r.pats.map((p) => `${COL}.ilike.${esc(p)}`);
    const earlier = RULES.slice(0, i).filter((e) => e.group !== g).flatMap((e) => e.pats.map((p) => `${COL}.ilike.${esc(p)}`));
    const any = own.length === 1 ? own[0] : `or(${own.join(',')})`;
    conds.push(earlier.length ? `and(${any},not.or(${earlier.join(',')}))` : any);
  });
  return conds.length ? (conds.length === 1 ? conds[0] : `or(${conds.join(',')})`) : null;
}

/**
 * "Not reserved" ("Full and Open", "Other Than Small Business", "No set aside used"): the labeller's not-reserved rule
 * AND NOT every rule that wins before it. Not a Map key: the Map's NONE box also holds "TBD" (not decided yet), which
 * says nothing about who may compete.
 */
export function forecastNotReservedOrExpr(): string {
  const i = RULES.findIndex((r) => r.notReserved);
  const own = RULES[i].pats.map((p) => `${COL}.ilike.${esc(p)}`);
  const earlier = RULES.slice(0, i).flatMap((e) => e.pats.map((p) => `${COL}.ilike.${esc(p)}`));
  return `and(or(${own.join(',')}),not.or(${earlier.join(',')}))`;
}

/** The groups a set-aside param (one key or a comma list) selects; null when it names no supported key. */
export function forecastSetAsideGroups(param: string | null | undefined): ForecastSetAsideGroup[] | null {
  const keys = String(param || '').split(',').map((k) => k.trim()).filter(Boolean);
  const groups = [...new Set(keys.flatMap((k) => KEY_GROUPS[k] ?? []))];
  return groups.length ? groups : null;
}

/**
 * The `.or()` expression for a set-aside param, or null when no supported key is named (then no filter is
 * applied, exactly as before). A key the Forecast surface cannot express (OTHER, NONE) is not filtered on.
 */
export function forecastSetAsideOrExpr(param: string | null | undefined): string | null {
  const groups = forecastSetAsideGroups(param);
  if (!groups) return null;
  const parts = groups.map(groupExpr).filter((x): x is string => !!x);
  return parts.length ? parts.join(',') : null;
}

const ilike = (value: string, pat: string) => {
  const re = new RegExp('^' + esc(pat).split('').map((c) => (c === '%' ? '.*' : c === '_' ? '.' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('') + '$', 'i');
  return re.test(value);
};

/** JS twin of the SQL: the group a value falls in (first matching rule), or null for no rule (OTHER/NONE by default). */
export function forecastSetAsideGroupOf(value: string | null | undefined): ForecastSetAsideGroup | null {
  const t = (value || '').trim();
  if (!t) return null;
  for (const r of RULES) if (r.pats.some((p) => ilike(t, p))) return r.group;
  return null;
}

/** JS twin of forecastSetAsideOrExpr for one value. */
export function forecastSetAsideMatches(value: string | null | undefined, param: string | null | undefined): boolean {
  const groups = forecastSetAsideGroups(param);
  if (!groups) return true;
  const g = forecastSetAsideGroupOf(value);
  return !!g && groups.includes(g);
}
