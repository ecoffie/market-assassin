/** get_expiring_contracts: the intent arguments reach the tool from the hosted registry, and are in its schema. */
import { describe, it, expect, vi } from 'vitest';

const tool = vi.hoisted(() => vi.fn(async () => ({ contracts: [], _meta: { grounded: false } })));
vi.mock('@/mcp/tools/expiring-contracts', async (orig) => ({ ...(await orig<typeof import('@/mcp/tools/expiring-contracts')>()), expiringContracts: tool }));

import { runMcpTool, listMcpTools } from './tool-registry';

describe('hosted get_expiring_contracts intent arguments', () => {
  it('declares eligible_set_asides, max_offers and competition', () => {
    const def = listMcpTools().map((d) => (d as { function?: { name?: string; parameters?: { properties?: Record<string, unknown> } } }).function).find((f) => f?.name === 'get_expiring_contracts');
    expect(Object.keys(def?.parameters?.properties ?? {})).toEqual(expect.arrayContaining(['eligible_set_asides', 'max_offers', 'competition']));
  });
  it('passes them through (a comma list for set-asides is split; an unknown competition value is dropped)', async () => {
    await runMcpTool('get_expiring_contracts', { naics: '238220', max_offers: 2, competition: 'not_competed', eligible_set_asides: 'SDVOSB, WOSB' }, { userEmail: 't@example.com' } as never);
    expect(tool).toHaveBeenLastCalledWith(expect.objectContaining({ max_offers: 2, competition: 'not_competed', eligible_set_asides: ['SDVOSB', 'WOSB'] }), { competition: true });
    await runMcpTool('get_expiring_contracts', { naics: '238220', competition: 'whatever' }, { userEmail: 't@example.com' } as never);
    expect(tool).toHaveBeenLastCalledWith(expect.objectContaining({ competition: undefined }), { competition: true });
  });
});
