/**
 * "What needs attention?" on /admin/data-inventory: ONE function for the header count and the list (2026-11-30).
 *
 * The header KPI used to count freshness alone while the Attention items panel listed four conditions, so the two
 * numbers disagreed. Both now read attentionItems(). A source corpus whose row count is unknown (null) used to be skipped
 * by `stored === 0`; it is now its own "Unmeasured" item: an unknown count is never silently healthy.
 */

/** Freshness states that need a person to look. Mirrors STATE_META[...].attention in the page (test-pinned). */
export const ATTENTION_FRESHNESS = ['STALE', 'UNREACHABLE', 'UNKNOWN'] as const;
/** Collector recurrence values that mean the scheduled job is not proven to be working. */
export const ATTENTION_RECURRENCE = ['failed', 'not_yet_reproven', 'no_terminal_status'] as const;

export type AttentionKind = 'freshness' | 'empty' | 'unmeasured' | 'collector' | 'registry';

export interface AttentionItem {
  key: string;
  kind: AttentionKind;
  /** Short label for the row badge, e.g. the freshness state or "Empty". */
  badge: string;
  text: string;
  /** Dataset key to jump to, when the item belongs to one dataset. */
  target?: string;
}

interface AttentionDataset {
  key: string;
  label: string;
  kind: string;
  stored: number | null;
  freshness: { state: string; schedules?: Array<{ job: string; recurrence: string; enabled?: boolean | null }> };
  surface?: { state: string };
}

const BADGE: Record<string, string> = { STALE: 'Stale', UNREACHABLE: 'Unreachable', UNKNOWN: 'Unknown' };

export function attentionItems(data: { datasets: AttentionDataset[]; registryDebt: unknown[] }): AttentionItem[] {
  const items: AttentionItem[] = [];
  for (const d of data.datasets) {
    if ((ATTENTION_FRESHNESS as readonly string[]).includes(d.freshness.state)) {
      items.push({ key: `f-${d.key}`, kind: 'freshness', badge: BADGE[d.freshness.state] ?? d.freshness.state, text: d.label, target: d.key });
    }
    if (d.kind === 'source_corpus' && d.stored === 0) items.push({ key: `e-${d.key}`, kind: 'empty', badge: 'Empty', text: `${d.label} holds 0 rows`, target: d.key });
    if (d.kind === 'source_corpus' && d.stored == null) items.push({ key: `u-${d.key}`, kind: 'unmeasured', badge: 'Unmeasured', text: `${d.label}: row count unmeasured`, target: d.key });
    for (const s of d.freshness.schedules ?? []) {
      if ((ATTENTION_RECURRENCE as readonly string[]).includes(s.recurrence)) {
        items.push({ key: `s-${d.key}-${s.job}`, kind: 'collector', badge: 'Collector', text: `${s.job}: ${s.recurrence.replace(/_/g, ' ')}`, target: d.key });
      } else if (s.enabled === false && d.surface?.state === 'customer_readable') {
        // A DISABLED collector behind data customers read: flag it now, not weeks later when freshness turns STALE.
        items.push({ key: `s-${d.key}-${s.job}`, kind: 'collector', badge: 'Collector', text: `${s.job}: disabled (customer-readable data)`, target: d.key });
      } else if (s.enabled == null && d.surface?.state === 'customer_readable') {
        // Unknown whether it is enabled at all: unknown is never healthy (same rule as an unmeasured corpus count).
        items.push({ key: `s-${d.key}-${s.job}`, kind: 'unmeasured', badge: 'Unmeasured', text: `${s.job}: collector state unknown (customer-readable data)`, target: d.key });
      }
    }
  }
  if (data.registryDebt.length) {
    items.push({ key: 'debt', kind: 'registry', badge: 'Registry', text: `${data.registryDebt.length} control-plane counts disagree with measurement` });
  }
  return items;
}

/** The header figure: every attention item, plus how many distinct datasets they touch. */
export function attentionSummary(data: Parameters<typeof attentionItems>[0]): { items: number; datasets: number } {
  const items = attentionItems(data);
  return { items: items.length, datasets: new Set(items.map((i) => i.target).filter(Boolean)).size };
}
