/**
 * A minimal CORRECT planner for the set-aside horizon-parity check. It never calls the live planner (only types are
 * imported), so a change to src/ cannot change what "correct" means here. It knows the matrix queries only.
 *
 * Eric 2026-12-23: plain words mean what a newcomer means. "Women Owned" includes EDWOSB, like "WOSB"; "Veteran Owned"
 * and "VOSB" include SDVOSB. "women contracts" / "veteran contracts" mean the same; "women's health services" and
 * "Veterans Affairs contracts" are not set-asides. A SAM code ("EDWOSB", "VSA", "SDVOSBC") is exact.
 */
import type { DiscoveryInput, Op } from '@/lib/discovery/plan';

/** What the check reads from a plan: its set-aside predicates on each horizon. */
export interface SetAsidePlanView {
  setAsides: string[];
  horizons: {
    open: { ops: Op[]; mapFilters: Record<string, string | undefined> };
    recompete: { ops: Op[] };
    forecast: { ops: Op[] };
  };
}

const OPEN: Record<string, string> = {
  sb: 'set_aside_code.in.("SBA","SBP")',
  sdvosb: 'set_aside_code.in.("SDVOSBC","SDVOSBS")',
  vosb: 'set_aside_code.in.("VSA","VSS")',
  veteran_group: 'set_aside_code.in.("VSA","VSS","SDVOSBC","SDVOSBS")',
  '8a': 'set_aside_code.in.("8A","8AN")',
  hubzone: 'set_aside_code.in.("HZC","HZS")',
  edwosb: 'set_aside_code.in.("EDWOSB","EDWOSBSS")',
  wosb_group: 'set_aside_code.in.("WOSB","WOSBSS","EDWOSB","EDWOSBSS")',
};
const enriched = (vals: string[]) => {
  const l = vals.map((v) => `"${v}"`).join(',');
  return `set_aside_enriched.in.(${l}),and(set_aside_enriched.is.null,set_aside_type.in.(${l}))`;
};
const RECOMPETE: Record<string, string> = {
  sb: enriched(['SB-Total', 'SB-Partial']),
  sdvosb: enriched(['SDVOSB']),
  vosb: enriched(['VOSB']),
  veteran_group: enriched(['VOSB', 'SDVOSB']),
  '8a': enriched(['8(a)']),
  hubzone: enriched(['HUBZone']),
  edwosb: enriched(['EDWOSB']),
  wosb_group: enriched(['WOSB', 'EDWOSB']),
};
const FORECAST: Record<string, string> = {
  sb: 'and(or(set_aside_type.ilike.sb,set_aside_type.ilike.%small business%),not.or(set_aside_type.ilike.%other than small%,set_aside_type.ilike.%veteran%,set_aside_type.ilike.%women%,set_aside_type.ilike.%sdvosb%,set_aside_type.ilike.%wosb%))',
  sdvosb: 'set_aside_type.ilike.%sdvosb%,set_aside_type.ilike.%service disabled%',
  vosb: 'and(set_aside_type.ilike.%veteran%,not.or(set_aside_type.ilike.%service disabled%,set_aside_type.ilike.%sdvosb%))',
  veteran_group: 'set_aside_type.ilike.%veteran%,set_aside_type.ilike.%sdvosb%,set_aside_type.ilike.%service disabled%',
  '8a': 'set_aside_type.ilike.%8_a_%',
  hubzone: 'set_aside_type.ilike.%hubzone%',
  edwosb: 'set_aside_type.ilike.%edwosb%,set_aside_type.ilike.%economically disadvantaged%',
  wosb_group: 'set_aside_type.ilike.%wosb%,set_aside_type.ilike.%women%owned%',
};
const ARG: Record<string, string> = {
  'Small Business': 'sb', SB: 'sb', SBA: 'sb',
  'Service-Disabled Veteran-Owned': 'sdvosb', SDVOSB_ONLY: 'sdvosb', SDVOSBC: 'sdvosb', SDVOSB: 'sdvosb',
  'Veteran Owned': 'veteran_group', VOSB: 'veteran_group', VSA: 'vosb',
  '8(a)': '8a', '8A': '8a', '8(A)': '8a',
  HUBZone: 'hubzone', HZ: 'hubzone', HZC: 'hubzone',
  'Women Owned': 'wosb_group', WOSB: 'wosb_group', EDWOSB: 'edwosb',
  'women contracts': 'wosb_group', 'veteran contracts': 'veteran_group',
};
/** The set-aside a matrix QUERY names in its text. */
const QUERY: Record<string, string[]> = {
  'IT services': [],
  '8a IT': ['8a'],
  'women contracts IT services': ['wosb_group'],
  'veteran contracts IT services': ['veteran_group'],
  "women's health services": [],
  'Veterans Affairs contracts': [],
};

export function compliantReferencePlan(input: DiscoveryInput): SetAsidePlanView {
  const q = String(input.query ?? '');
  const fromQuery = QUERY[q];
  if (!fromQuery) throw new Error(`reference planner: unknown matrix query "${q}"`);
  const raw = String(input.setAside || '').trim();
  const cats = [...fromQuery, ...(ARG[raw] ? [ARG[raw]] : [])];
  return {
    setAsides: [],
    horizons: {
      open: { mapFilters: { status: 'active' }, ops: cats.map((c) => ({ op: 'or', expr: OPEN[c] }) as Op) },
      recompete: { ops: cats.map((c) => ({ op: 'or', expr: RECOMPETE[c] }) as Op) },
      forecast: { ops: cats.map((c) => ({ op: 'or', expr: FORECAST[c] }) as Op) },
    },
  };
}
