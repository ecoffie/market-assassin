/**
 * Live FIND 2026-11-23 ("landscaping", VA): "Landscaping Equipment" (PSC 3750) is a PRODUCT buy.
 * It stays a match on its own words, but is labelled purchase_type=product and says so.
 * Presentation only: classification and order are unchanged. HERMETIC, real row shapes.
 */
import { describe, it, expect } from 'vitest';
import { findOpportunities } from './find-opportunities';
import { purchaseTypeFor } from './match-evidence';

type Row = Record<string, unknown>;

function fakeClient(tables: Record<string, Row[]>) {
  const make = (table: string) => {
    let head = false;
    const rows = tables[table] || [];
    const builder: Record<string, unknown> = {};
    for (const m of ['select', 'or', 'eq', 'is', 'gt', 'lt', 'gte', 'lte', 'ilike', 'like', 'in', 'not', 'order', 'limit', 'range', 'neq', 'filter', 'contains', 'overlaps', 'match', 'textSearch', 'maybeSingle', 'single']) {
      builder[m] = (...args: unknown[]) => {
        if (m === 'select' && (args[1] as { head?: boolean } | undefined)?.head) head = true;
        return builder;
      };
    }
    builder.then = (resolve: (v: unknown) => unknown) =>
      resolve(head ? { data: null, count: rows.length, error: null } : { data: rows, count: rows.length, error: null });
    return builder;
  };
  return { from: (t: string) => make(t), rpc: () => Promise.resolve({ data: null, error: null }) } as never;
}

const EQUIPMENT: Row = {
  notice_id: 'eq1', title: '3750--VR&E Landscaping Equipment for Self-Employment;  Base; Award',
  department: 'VETERANS AFFAIRS, DEPARTMENT OF', sub_tier: 'VETERANS AFFAIRS, DEPARTMENT OF', naics_code: '333112',
  psc_code: '3750', description: 'Landscaping equipment for a veteran self-employment plan.', set_aside_code: null,
  set_aside_description: null, notice_type: 'Solicitation', response_deadline: new Date(Date.now() + 8 * 86400_000).toISOString(),
  ui_link: null, solicitation_number: '36C10D27Q0012', pop_state: null, pop_city: null, office_address: null, map_lat: null,
  updated_at: new Date().toISOString(), active: true,
};

describe('product buys are labelled as what they are', () => {
  it('equipment notice says it is a product purchase', async () => {
    const res = await findOpportunities(
      { query: 'landscaping', agency: 'VA', limit_per_horizon: 25 },
      { client: fakeClient({ sam_opportunities: [EQUIPMENT], recompete_opportunities: [], agency_forecasts: [] }) },
    );
    const eq = res.horizons.open_now.items.find((i) => i.notice_id === 'eq1');
    expect(eq?.purchase_type).toBe('product');
    expect(eq?.why_this_matched).toMatch(/It buys a product \(equipment, supplies or a software license\), not a service/);
  });

  it('purchaseTypeFor', () => {
    expect(purchaseTypeFor('3750')).toBe('product');
    expect(purchaseTypeFor('7A21')).toBe('product'); // perpetual-license software
    expect(purchaseTypeFor('7B22')).toBe('product');
    expect(purchaseTypeFor('S208')).toBe('service');
    expect(purchaseTypeFor(null)).toBeNull();
  });
});
