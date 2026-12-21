/**
 * Synthetic preview timing helpers for measuring profile agency filtering load
 * (before = single capped limit query / auto-seeded behavior, after = bounded
 * 4,000-row scan + compiled agency filter for customer-chosen lists).
 *
 * Synthetic profiles ONLY — never contains customer names, emails, or real profiles.
 */

export interface SyntheticTimingProfile {
  label: string;
  workload: 'briefing' | 'alert';
  naicsCodes: string[];
  keywords: string[];
  agencies: string[];
  fullMarketKeywordScan: boolean;
}

const FEDCIV_CORE = [
  'Department of Health and Human Services (HHS)',
  'Department of Commerce (DOC)',
  'Department of Homeland Security (DHS)',
  'Department of the Interior (DOI)',
  'Department of the Treasury',
  'General Services Administration',
  'NOAA',
  'NIH',
];

const FEDCIV_BROAD = [
  ...FEDCIV_CORE,
  'Department of Transportation',
  'Department of Energy',
  'Department of Agriculture',
  'Department of Justice',
  'Department of Labor',
  'Environmental Protection Agency',
  'NASA',
  'Small Business Administration',
  'FAA',
  'CISA',
  'FEMA',
  'NIST',
];

/** Pure synthetic NAICS/agency workloads (public industry codes only, zero customer data). */
export const SYNTHETIC_BENCHMARK_PROFILES: readonly SyntheticTimingProfile[] = [
  {
    label: 'briefing-it-systems-541512',
    workload: 'briefing',
    naicsCodes: ['541512'],
    keywords: ['cloud', 'modernization'],
    agencies: FEDCIV_CORE,
    fullMarketKeywordScan: false,
  },
  {
    label: 'briefing-custom-programming-541511',
    workload: 'briefing',
    naicsCodes: ['541511'],
    keywords: ['software'],
    agencies: FEDCIV_BROAD,
    fullMarketKeywordScan: false,
  },
  {
    label: 'briefing-engineering-541330',
    workload: 'briefing',
    naicsCodes: ['541330'],
    keywords: ['engineering'],
    agencies: FEDCIV_CORE,
    fullMarketKeywordScan: false,
  },
  {
    label: 'briefing-facilities-561210',
    workload: 'briefing',
    naicsCodes: ['561210'],
    keywords: ['facilities'],
    agencies: FEDCIV_CORE,
    fullMarketKeywordScan: false,
  },
  {
    label: 'briefing-construction-236220',
    workload: 'briefing',
    naicsCodes: ['236220'],
    keywords: ['renovation'],
    agencies: ['Department of Veterans Affairs', 'General Services Administration', 'Department of the Interior (DOI)'],
    fullMarketKeywordScan: false,
  },
  {
    label: 'alert-it-systems-541512',
    workload: 'alert',
    naicsCodes: ['541512', '541519'],
    keywords: ['cybersecurity', 'cloud'],
    agencies: FEDCIV_BROAD,
    fullMarketKeywordScan: true,
  },
  {
    label: 'alert-management-consulting-541611',
    workload: 'alert',
    naicsCodes: ['541611'],
    keywords: ['program management'],
    agencies: FEDCIV_CORE,
    fullMarketKeywordScan: true,
  },
  {
    label: 'alert-scientific-consulting-541690',
    workload: 'alert',
    naicsCodes: ['541690'],
    keywords: ['environmental'],
    agencies: ['Environmental Protection Agency', 'Department of the Interior (DOI)', 'NOAA'],
    fullMarketKeywordScan: true,
  },
];

const PRODUCTION_HOSTS = new Set([
  'getmindy.ai',
  'www.getmindy.ai',
  'mcp.getmindy.ai',
  'market-assassin.vercel.app',
  'market-assassin-eric-coffies-projects.vercel.app',
  'market-assassin-git-main-eric-coffies-projects.vercel.app',
]);

/**
 * Preview-only host guard (matches docs/agents/evals-first.md): accepts *.vercel.app
 * PR previews and localhost/127.0.0.1; refuses production domains and production aliases.
 */
export function isAllowedPreviewOrigin(rawUrl: string): { ok: true; origin: string } | { ok: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: `Invalid URL: ${rawUrl}` };
  }
  const host = parsed.hostname.toLowerCase();
  if (PRODUCTION_HOSTS.has(host)) {
    return { ok: false, reason: `Refusing production host "${host}". Pass a PR preview (*.vercel.app) or localhost.` };
  }
  if (host === 'localhost' || host === '127.0.0.1') {
    return { ok: true, origin: parsed.origin };
  }
  if (parsed.protocol === 'https:' && host.endsWith('.vercel.app')) {
    return { ok: true, origin: parsed.origin };
  }
  return { ok: false, reason: `Refusing non-preview host "${host}". Expected https://*.vercel.app or localhost.` };
}

/** Nearest-rank percentile over a non-empty array of millisecond timings. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  const idx = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  return Math.round(sorted[idx]! * 10) / 10;
}

export interface LatencySummary {
  count: number;
  p50Ms: number | null;
  p95Ms: number | null;
  maxMs: number | null;
}

export function summarizeLatencies(values: readonly number[]): LatencySummary {
  if (values.length === 0) {
    return { count: 0, p50Ms: null, p95Ms: null, maxMs: null };
  }
  return {
    count: values.length,
    p50Ms: percentile(values, 50),
    p95Ms: percentile(values, 95),
    maxMs: Math.round(Math.max(...values) * 10) / 10,
  };
}
