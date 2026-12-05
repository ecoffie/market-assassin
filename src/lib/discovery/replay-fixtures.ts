/**
 * The MCP FIND replay fixture set and snapshot normalizer, shared by scripts/mcp-find-replay.ts and the
 * `mcp-find-replay` eval suite (src/lib/evals/suites/find-replay.ts). A snapshot keeps, per horizon: status, matched
 * count, error class, evidence counts, and the ordered identities + evidence class of the returned items.
 */
import type { FindOpportunitiesInput } from '@/lib/opportunities/find-opportunities';

export const MCP_FIXTURES: Array<{ id: string; input: FindOpportunitiesInput }> = [
  ['541320', { query: '541320' }],
  ['5413', { query: '5413' }],
  ['pam', { query: 'pam' }],
  ['ai governance', { query: 'ai governance' }],
  ['artificial intelligence governance', { query: 'artificial intelligence governance' }],
  ['cybersecurity', { query: 'cybersecurity' }],
  ['janitorial', { query: 'janitorial' }],
  ['market research', { query: 'market research' }],
  ['zzzxxyyqqq', { query: 'zzzxxyyqqq' }],
  ['veterans affairs', { query: 'veterans affairs' }],
  ['janitorial + agency=VA', { query: 'janitorial', agency: 'VA' }],
  ['janitorial + agency=USDA', { query: 'janitorial', agency: 'USDA' }],
  ['management', { query: 'management' }],
  ['drones', { query: 'drones' }],
  ['"ai governance"', { query: '"ai governance"' }],
  ['8a', { query: '8a' }],
  ['follow-on support', { query: 'follow-on support' }],
  ['Show me USDA opportunities', { query: 'Show me USDA opportunities' }],
  ['SDVOSB cybersecurity opportunities in Virginia', { query: 'SDVOSB cybersecurity opportunities in Virginia' }],
  ['cyber cloud compliance network server', { query: 'cyber cloud compliance network server' }],
  ['cyber, cloud', { query: 'cyber, cloud' }],
  ['janitorial or landscaping', { query: 'janitorial or landscaping' }],
  ['Pro Audio', { query: 'Pro Audio' }],
  ['541512 -computers', { query: '541512 -computers' }],
  ['-computers', { query: '-computers' }],
  ['Naval facilities in Nevada', { query: 'Naval facilities in Nevada' }],
  ['cybersecurity + agency=SOCOM', { query: 'cybersecurity', agency: 'SOCOM' }],
  ['IT services + location=VA', { query: 'IT services', location: 'Virginia' }],
].map(([id, input]) => ({ id: id as string, input: { limit_per_horizon: 10, ...(input as FindOpportunitiesInput) } }));

/* eslint-disable @typescript-eslint/no-explicit-any */
export function normalizeFindResult(r: any) {
  const out: any = { billing_outcome: r._meta?.billing_outcome ?? null, grounded: r._meta?.grounded, degraded: r._meta?.degraded, horizons: {} };
  for (const k of ['open_now', 'coming_back', 'coming_soon']) {
    const h = r.horizons?.[k];
    if (!h) continue;
    out.horizons[k] = {
      status: h.status,
      matched_count: h.matched_count,
      error: h.error?.class ?? null,
      evidence_counts: h.evidence_counts ?? null,
      items: (h.items || []).map((i: any) => ({ id: String(i.identity?.id), title: String(i.title || '').slice(0, 80), cls: i.evidence_class ?? null, naics: i.naics_code ?? null, buyer: i.buyer ?? null })),
    };
  }
  return out;
}
