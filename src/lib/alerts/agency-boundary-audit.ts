/**
 * Did what we DELIVERED stay inside the agencies a customer confirmed? Read from the delivery logs
 * (alert_log, briefing_log), not from the code that built the email: a merged fix is not proof that a
 * customer's email changed. Pure; `npm run verify:oracles -- --only agency-boundary` supplies the rows.
 *
 * An item is judged by its SAM notice (department + sub-tier), because the logs keep only a display
 * agency. An item we cannot look up is `unjudged`, never counted as clean.
 *
 * The confirmed list is today's list. A customer who changed it since a delivery is judged by the new one.
 */
import { compileProfileAgencies } from './agency-match';

export interface BoundaryProfile { user_email: string; agencies: string[] | null; agencies_source: string | null }
export interface DeliveryRow { user_email: string; date: string; surface: string; items: unknown }
export type BuyerById = Map<string, { department: string | null; sub_tier: string | null }>;

export interface BoundaryCount { customers: number; deliveries: number; judged: number; outside: number; unjudged: number; customersOutside: number }

/** The SAM notice id of a logged item. Briefing items keep the real one in samNoticeId. */
export function deliveredNoticeId(item: unknown): string | null {
  const o = item as { samNoticeId?: unknown; noticeId?: unknown } | null;
  const id = o?.samNoticeId || o?.noticeId;
  return typeof id === 'string' && id ? id : null;
}

/** A skipped/failed row logs one context object, which is not an item. */
export function deliveredItems(items: unknown): unknown[] {
  return Array.isArray(items)
    ? items.filter((i) => !!i && typeof i === 'object' && ('noticeId' in i || 'samNoticeId' in i || 'title' in i))
    : [];
}

/** Per surface, before and from `fixedOn` (YYYY-MM-DD, inclusive in `after`). Only enforceable profiles count. */
export function auditAgencyBoundary(
  profiles: BoundaryProfile[], deliveries: DeliveryRow[], buyers: BuyerById, fixedOn: string,
): Record<string, { before: BoundaryCount; after: BoundaryCount }> {
  const compiled = new Map(profiles
    .map((p) => [p.user_email, compileProfileAgencies(p.agencies, { agenciesSource: p.agencies_source })] as const)
    .filter(([, c]) => c.applied));
  const empty = () => ({ customers: new Set<string>(), outsideBy: new Set<string>(), deliveries: 0, judged: 0, outside: 0, unjudged: 0 });
  const acc: Record<string, { before: ReturnType<typeof empty>; after: ReturnType<typeof empty> }> = {};
  for (const d of deliveries) {
    const boundary = compiled.get(d.user_email);
    if (!boundary) continue;
    const c = (acc[d.surface] ??= { before: empty(), after: empty() })[d.date >= fixedOn ? 'after' : 'before'];
    c.customers.add(d.user_email);
    c.deliveries++;
    for (const item of deliveredItems(d.items)) {
      const buyer = buyers.get(deliveredNoticeId(item) ?? '');
      if (!buyer || (!buyer.department && !buyer.sub_tier)) { c.unjudged++; continue; }
      c.judged++;
      if (!boundary.matches(buyer.department, buyer.sub_tier)) { c.outside++; c.outsideBy.add(d.user_email); }
    }
  }
  const out = (c: ReturnType<typeof empty>): BoundaryCount => ({
    customers: c.customers.size, deliveries: c.deliveries, judged: c.judged, outside: c.outside, unjudged: c.unjudged, customersOutside: c.outsideBy.size,
  });
  return Object.fromEntries(Object.entries(acc).map(([k, v]) => [k, { before: out(v.before), after: out(v.after) }]));
}

/** fail = something outside was delivered since the fix. unmeasured = nothing judged since the fix, or items we could not judge. */
export function boundaryVerdict(after: BoundaryCount): 'pass' | 'fail' | 'unmeasured' {
  if (after.outside > 0) return 'fail';
  return after.judged === 0 || after.unjudged > 0 ? 'unmeasured' : 'pass';
}
