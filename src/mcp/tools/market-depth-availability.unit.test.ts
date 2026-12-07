import { expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET } from '@/app/api/gov-buyer/market-research/route';

const market = vi.hoisted(() => vi.fn());
vi.mock('@/lib/gov-buyer/auth', () => ({ requireGovBuyer: async () => ({ ok: true }) }));
vi.mock('@/lib/gov-buyer/market-research', () => ({ runMarketResearch: market }));
vi.mock('@/mcp/tools/solicitation-incumbent', () => ({
  getSolicitationIncumbent: async () => ({ notice: { notice_id: 'fixture', naics: '541512' }, _meta: {} }),
}));
vi.mock('@/mcp/tools/solicitation-documents', () => ({ solicitationDocuments: async () => ({}) }));
vi.mock('@/mcp/tools/pricing-intel', () => ({ getPricingIntel: async () => null }));
vi.mock('@/mcp/tools/federal-contacts', () => ({ searchFederalContacts: async () => null }));
vi.mock('@/mcp/tools/incumbent-financials', () => ({ getIncumbentFinancials: async () => null }));

import { assessMarketDepth } from './market-depth';
import { buildPursuitDossier } from './pursuit-dossier';

it.each([true, false])('distinguishes measured zero and degraded=%s in depth and the dossier', async (degraded) => {
  market.mockResolvedValue({ marketDepth: 0, capableDepth: 0, dataDegraded: degraded });
  const count = degraded ? null : 0;
  const response = await GET(new NextRequest('http://localhost/api/gov-buyer/market-research?naics=541512'));
  expect(await response.json()).toMatchObject({ capableDepth: count });
  const depth = await assessMarketDepth({ naics: '541512' });
  expect(depth).toMatchObject({ capable_depth: count, _meta: { capable_depth: count, degraded } });
  const dossier = await buildPursuitDossier({ solicitation_number: 'FIXTURE' });
  expect(dossier).toMatchObject({ competition: { capable_depth: count }, _meta: { degraded } });
});
