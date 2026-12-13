/**
 * GAO protest base rates: department detection and counting. Pure; used by scripts/gao-protest-eval/base-rates.mts.
 * Rules are in that script's header. Unknown is never zero: unlabeled decisions are counted with their reason.
 */
import type { Outcome } from './outcome';

export type Labeled =
  | { year: number; department: string; status: 'confirmed' | 'ruling_only'; outcome: Outcome }
  | { year: number; department: string; status: 'unlabeled'; reason: string };

/** Department keywords, most specific first. A DoD component counts as the Department of Defense. */
const DEPARTMENTS: ReadonlyArray<[RegExp, string]> = [
  [/\b(Department of (the )?(Army|Navy|Air Force)|Army|Navy|Air Force|Marine Corps|Space Force|Defense Logistics Agency|Defense Information Systems Agency|Defense Health Agency|Missile Defense Agency|Defense Threat Reduction Agency|Washington Headquarters Services|Department of Defense|U\.S\. (Special Operations|Transportation) Command|Defense Commissary Agency|National Geospatial-Intelligence Agency)\b/, 'Department of Defense'],
  [/\b(Department of Veterans Affairs|Veterans Affairs)\b/, 'Department of Veterans Affairs'],
  [/\b(Department of Homeland Security|Customs and Border Protection|Coast Guard|Federal Emergency Management Agency|Immigration and Customs Enforcement|Transportation Security Administration|Secret Service|Citizenship and Immigration Services)\b/, 'Department of Homeland Security'],
  [/\b(Department of Health and Human Services|National Institutes of Health|Centers for Disease Control|Indian Health Service|Food and Drug Administration|Centers for Medicare)\b/, 'Department of Health and Human Services'],
  [/\b(Department of Justice|Bureau of Prisons|Federal Bureau of Investigation|Drug Enforcement Administration|Marshals Service)\b/, 'Department of Justice'],
  [/\b(Department of State)\b/, 'Department of State'],
  [/\b(Department of (the )?Interior|Bureau of Land Management|National Park Service|Bureau of Reclamation|Fish and Wildlife Service|Bureau of Indian Affairs)\b/, 'Department of the Interior'],
  [/\b(Department of Agriculture|Forest Service)\b/, 'Department of Agriculture'],
  [/\b(Department of Energy)\b/, 'Department of Energy'],
  [/\b(Department of (the )?Treasury|Internal Revenue Service|Bureau of the Fiscal Service|United States Mint)\b/, 'Department of the Treasury'],
  [/\b(Department of Commerce|Census Bureau|National Oceanic and Atmospheric Administration|Patent and Trademark Office)\b/, 'Department of Commerce'],
  [/\b(Department of Transportation|Federal Aviation Administration)\b/, 'Department of Transportation'],
  [/\b(Department of Labor)\b/, 'Department of Labor'],
  [/\b(Department of Education)\b/, 'Department of Education'],
  [/\b(Department of Housing and Urban Development)\b/, 'Department of Housing and Urban Development'],
  [/\b(General Services Administration)\b/, 'General Services Administration'],
  [/\b(National Aeronautics and Space Administration)\b/, 'NASA'],
  [/\b(Agency for International Development)\b/, 'USAID'],
  [/\b(Environmental Protection Agency)\b/, 'Environmental Protection Agency'],
  [/\b(Small Business Administration)\b/, 'Small Business Administration'],
  [/\b(Social Security Administration)\b/, 'Social Security Administration'],
];

/** The department named in the decision's opening paragraph (the text after the DECISION header), or "not stated". */
export function departmentOf(decisionText: string): string {
  const lines = decisionText.split('\n').map((l) => l.trim());
  const di = lines.indexOf('DECISION');
  const opening = (di >= 0 ? lines.slice(di + 1, di + 3) : lines.slice(0, 3)).join(' ');
  for (const [re, name] of DEPARTMENTS) if (re.test(opening)) return name;
  return 'not stated';
}

type Counts = { sustained: number; denied: number; dismissed: number };
const empty = (): Counts => ({ sustained: 0, denied: 0, dismissed: 0 });
const rates = (c: Counts) => {
  const merits = c.sustained + c.denied;
  const n = merits + c.dismissed;
  return {
    ...c,
    n,
    sustain_rate_on_merits: merits ? Math.round((1000 * c.sustained) / merits) / 10 : null,
    dismissed_share: n ? Math.round((1000 * c.dismissed) / n) / 10 : null,
  };
};

export function summarize(rows: Labeled[]) {
  const coverage = { confirmed: 0, ruling_only: 0, unlabeled: 0, unlabeled_by_reason: {} as Record<string, number> };
  const overall = empty();
  const rulingOnly = empty();
  const byYear = new Map<number, Counts>();
  const byDept = new Map<string, Counts>();
  for (const r of rows) {
    if (r.status === 'unlabeled') {
      coverage.unlabeled++;
      coverage.unlabeled_by_reason[r.reason] = (coverage.unlabeled_by_reason[r.reason] ?? 0) + 1;
      continue;
    }
    if (r.status === 'ruling_only') { coverage.ruling_only++; rulingOnly[r.outcome]++; continue; }
    coverage.confirmed++;
    overall[r.outcome]++;
    if (!byYear.has(r.year)) byYear.set(r.year, empty());
    byYear.get(r.year)![r.outcome]++;
    if (!byDept.has(r.department)) byDept.set(r.department, empty());
    byDept.get(r.department)![r.outcome]++;
  }
  return {
    coverage,
    overall: rates(overall),
    ruling_only: rates(rulingOnly),
    by_year: [...byYear.entries()].sort((a, b) => a[0] - b[0]).map(([year, c]) => ({ year, ...rates(c) })),
    by_department: [...byDept.entries()].map(([department, c]) => ({ department, ...rates(c) })).sort((a, b) => b.n - a.n),
  };
}
