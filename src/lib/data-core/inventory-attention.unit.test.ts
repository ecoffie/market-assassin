import { describe, expect, it } from 'vitest';
import { ATTENTION_FRESHNESS, attentionItems, attentionSummary } from './inventory-attention';
import { STATE_META } from '@/app/admin/data-inventory/charts';

const ds = (o: Partial<{ key: string; label: string; kind: string; stored: number | null; state: string; schedules: Array<{ job: string; recurrence: string }> }>) => ({
  key: o.key ?? 'k', label: o.label ?? 'Dataset', kind: o.kind ?? 'source_corpus', stored: o.stored === undefined ? 10 : o.stored,
  freshness: { state: o.state ?? 'CURRENT', schedules: o.schedules },
});

describe('inventory attention: one number, one function', () => {
  it('counts every condition the list shows: freshness, empty, unmeasured, collector, registry', () => {
    const data = {
      datasets: [
        ds({ key: 'a', state: 'STALE' }),
        ds({ key: 'b', stored: 0 }),
        ds({ key: 'c', stored: null }),
        ds({ key: 'd', schedules: [{ job: 'sync-d', recurrence: 'failed' }, { job: 'sync-d2', recurrence: 'ok' }] }),
        ds({ key: 'e', kind: 'derived_intelligence', stored: null }), // a non-corpus unknown is not a source-count item
        ds({ key: 'f' }),
      ],
      registryDebt: [{ where: 'x', claimed: 1, measured: 2 }],
    };
    const items = attentionItems(data);
    expect(items.map((i) => i.kind)).toEqual(['freshness', 'empty', 'unmeasured', 'collector', 'registry']);
    // The header used to count freshness only (1 here); now it equals the list.
    expect(attentionSummary(data)).toEqual({ items: items.length, datasets: 4 });
  });
  it('an unknown corpus row count is "Unmeasured", never silently healthy', () => {
    const [it] = attentionItems({ datasets: [ds({ key: 'z', label: 'Thing', stored: null })], registryDebt: [] });
    expect(it).toMatchObject({ kind: 'unmeasured', badge: 'Unmeasured', target: 'z' });
  });
  it('a stale dataset with a failed collector is two items on one dataset', () => {
    const s = attentionSummary({ datasets: [ds({ key: 'a', state: 'UNREACHABLE', schedules: [{ job: 'j', recurrence: 'no_terminal_status' }] })], registryDebt: [] });
    expect(s).toEqual({ items: 2, datasets: 1 });
  });
  it('a DISABLED collector on a customer-readable dataset is a Collector item before freshness turns stale', () => {
    const base = { key: 'x', label: 'X', kind: 'source_corpus', stored: 5 };
    const on = (surface: string) => attentionItems({ datasets: [{ ...base, surface: { state: surface }, freshness: { state: 'CURRENT', schedules: [{ job: 'sync-x', recurrence: 'ok', enabled: false }] } }], registryDebt: [] });
    expect(on('customer_readable')).toEqual([expect.objectContaining({ kind: 'collector', text: 'sync-x: disabled (customer-readable data)' })]);
    expect(on('internal_only')).toEqual([]);
  });
  it('a collector whose enabled state is UNKNOWN on customer-readable data is an Unmeasured item', () => {
    const base = { key: 'y', label: 'Y', kind: 'source_corpus', stored: 5 };
    const items = attentionItems({ datasets: [{ ...base, surface: { state: 'customer_readable' }, freshness: { state: 'CURRENT', schedules: [{ job: 'sync-y', recurrence: 'ok', enabled: null }] } }], registryDebt: [] });
    expect(items).toEqual([expect.objectContaining({ kind: 'unmeasured', badge: 'Unmeasured', text: 'sync-y: collector state unknown (customer-readable data)' })]);
    // An enabled collector is fine.
    expect(attentionItems({ datasets: [{ ...base, surface: { state: 'customer_readable' }, freshness: { state: 'CURRENT', schedules: [{ job: 'sync-y', recurrence: 'ok', enabled: true }] } }], registryDebt: [] })).toEqual([]);
  });
  it('the freshness states that need attention match the page legend', () => {
    const fromPage = Object.entries(STATE_META).filter(([, m]) => m.attention).map(([k]) => k).sort();
    expect(fromPage).toEqual([...ATTENTION_FRESHNESS].sort());
  });
});
