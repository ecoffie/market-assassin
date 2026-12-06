/**
 * Recompete compute-once parity fixtures (Gate 2), shared by scripts/recompete-parity.ts and the `recompete-parity`
 * eval suite. Ids are stable: they key the suite's cases and baseline.
 */
import { FIXTURES } from '@/lib/discovery/__fixtures__/fixtures';

export type Params = Record<string, string>;
export type BBox = { west: number; south: number; east: number; north: number };
const CONUS: BBox = { west: -125, south: 24, east: -66.9, north: 49.6 };
const DC: BBox = { west: -77.2, south: 38.8, east: -76.9, north: 39.0 };
const OCEAN: BBox = { west: -40, south: 10, east: -30, north: 20 };
const ALASKA: BBox = { west: -170, south: 50, east: -129, north: 72 };

export function recompeteParityFixtures(): Array<{ id: string; params: Params; bbox: BBox }> {
  const s: Array<{ id: string; params: Params; bbox: BBox }> = [];
  const toParams = (inp: Record<string, unknown>): Params => {
    const p: Params = {};
    if (inp.query) p.q = String(inp.query);
    if (inp.agency) p.agency = String(inp.agency);
    if (inp.naics) p.naics = String(inp.naics);
    if (inp.state) p.state = String(inp.state);
    return p;
  };
  // 1 · every canonical discovery fixture (the golden-plan + cross-surface set)
  for (const f of FIXTURES) s.push({ id: `canon:${f.id}`, params: toParams(f.input as unknown as Record<string, unknown>), bbox: CONUS });
  // 2 · the Gate 1 acceptance queries not already in the canonical set
  s.push({ id: 'gate:broad capability list', params: { q: 'program management, training, technical writing, logistics, data analytics, systems engineering' }, bbox: CONUS });
  s.push({ id: 'gate:nonsense', params: { q: 'xqzvplk florbnax' }, bbox: CONUS });
  s.push({ id: 'gate:NAICS 541512', params: { naics: '541512' }, bbox: CONUS });
  // 3 · every Maps SURFACE filter (the part of the market the plan does not own)
  s.push({ id: 'surface:setAside SB-Total + 541512', params: { naics: '541512', setAside: 'SB-Total' }, bbox: CONUS });
  s.push({ id: 'surface:setAside 8(a) + cybersecurity', params: { q: 'cybersecurity', setAside: '8(a)' }, bbox: CONUS });
  s.push({ id: 'surface:subAgency Veterans + janitorial', params: { q: 'janitorial', subAgency: 'Veterans' }, bbox: CONUS });
  s.push({ id: 'surface:value 1M–50M + cybersecurity', params: { q: 'cybersecurity', minValue: '1000000', maxValue: '50000000' }, bbox: CONUS });
  s.push({ id: 'surface:sap friendly + 541512', params: { naics: '541512', sap: 'friendly' }, bbox: CONUS });
  s.push({ id: 'surface:sap gated + software license', params: { q: 'software license', sap: 'gated' }, bbox: CONUS });
  s.push({ id: 'surface:likelihood high + 236220', params: { naics: '236220', likelihood: 'high' }, bbox: CONUS });
  s.push({ id: 'surface:leadMax 6 + cybersecurity', params: { q: 'cybersecurity', leadMax: '6' }, bbox: CONUS });
  s.push({ id: 'surface:agency VA + state VA', params: { agency: 'VA', state: 'VA' }, bbox: CONUS });
  s.push({ id: 'surface:everything at once', params: { q: 'cybersecurity', setAside: 'SB-Total', minValue: '100000', sap: 'friendly', likelihood: 'high', leadMax: '12' }, bbox: CONUS });
  // 4 · presentation: other viewports (bbox only changes pins/in-view/follow-ons, never the market)
  s.push({ id: 'bbox:DC janitorial', params: { q: 'janitorial' }, bbox: DC });
  s.push({ id: 'bbox:DC 541512', params: { naics: '541512' }, bbox: DC });
  s.push({ id: 'bbox:ocean cybersecurity', params: { q: 'cybersecurity' }, bbox: OCEAN });
  s.push({ id: 'bbox:Alaska broad', params: { q: 'program management, training, technical writing, logistics, data analytics, systems engineering' }, bbox: ALASKA });
  return s;
}
