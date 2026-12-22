/**
 * Did what we DELIVERED stay inside the agencies a customer confirmed? Read from the delivery logs
 * (alert_log, briefing_log), not from the code that built the email: a merged fix is not proof that a
 * customer's email changed. Pure; `npm run verify:oracles -- --only agency-boundary` supplies the rows.
 *
 * An item is judged by its SAM notice (department + sub-tier). Without one (weekly briefing items may
 * carry another source id) the logged agency decides, but only if it names a known agency. Anything else,
 * including items a row counted but did not record, is `unjudged`, never counted as clean.
 *
 * The confirmed list is today's list. A customer who changed it since a delivery is judged by the new one.
 */
import { compileProfileAgencies, profileAgencyIdentity } from './agency-match';

export interface BoundaryProfile { user_email: string; agencies: string[] | null; agencies_source: string | null }
/** `at` = when it was actually sent (a retry keeps its original alert_date). `count` = items the row says it had. */
export interface DeliveryRow { user_email: string; at: string; surface: string; items: unknown; count?: number | null }
export type BuyerById = Map<string, { department: string | null; sub_tier: string | null }>;

export interface BoundaryCount { customers: number; deliveries: number; judged: number; outside: number; unjudged: number; customersOutside: number }

/**
 * The profile seeder writes at most 10 agencies. A longer list of unknown origin is NOT proof the customer
 * chose it: search capture appends one agency per search with no cap, and workspace defaults can be any length.
 */
export const AUTO_SEED_MAX = 10;

/** Who has an agency list, by how it came to be set. Only `confirmed` is enforced. */
export function agencyListPopulations(profiles: BoundaryProfile[]) {
  const withList = profiles.filter((p) => (p.agencies ?? []).some((a) => String(a || '').trim()));
  const unknown = withList.filter((p) => p.agencies_source !== 'user_confirmed' && p.agencies_source !== 'auto_seeded');
  const unknownLong = unknown.filter((p) => (p.agencies ?? []).length > AUTO_SEED_MAX);
  return {
    confirmed: withList.filter((p) => p.agencies_source === 'user_confirmed'),
    autoSeeded: withList.filter((p) => p.agencies_source === 'auto_seeded'),
    unknownLong,
    unknownShort: unknown.filter((p) => !unknownLong.includes(p)),
  };
}

/** The source id of a logged item: a briefing's real SAM id, an alert's notice id, or a weekly item's source id. */
export function deliveredNoticeId(item: unknown): string | null {
  const o = item as { samNoticeId?: unknown; noticeId?: unknown; sourceId?: unknown } | null;
  const id = o?.samNoticeId || o?.noticeId || o?.sourceId;
  return typeof id === 'string' && id ? id : null;
}

const ITEM_KEYS = ['noticeId', 'samNoticeId', 'sourceId', 'title', 'contractName'];

/** A skipped/failed row logs one context object, which is not an item. */
export function deliveredItems(items: unknown): unknown[] {
  return Array.isArray(items)
    ? items.filter((i) => !!i && typeof i === 'object' && ITEM_KEYS.some((k) => k in i))
    : [];
}

/** Per surface, before and from `fixedOn` (ISO date or time, inclusive in `after`). Only enforceable profiles count. */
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
    const c = (acc[d.surface] ??= { before: empty(), after: empty() })[d.at >= fixedOn ? 'after' : 'before'];
    c.customers.add(d.user_email);
    c.deliveries++;
    const items = deliveredItems(d.items);
    // Sent but not recorded: weekly alerts log 5 of up to 15 items. Hidden matches are logged outside the count.
    const recorded = items.filter((i) => !(i as { hiddenMatch?: unknown }).hiddenMatch).length;
    c.unjudged += Math.max(0, (d.count ?? (items.length ? 0 : 1)) - recorded);
    for (const item of items) {
      const buyer = buyers.get(deliveredNoticeId(item) ?? '');
      let inside: boolean;
      if (buyer && (buyer.department || buyer.sub_tier)) inside = boundary.matches(buyer.department, buyer.sub_tier);
      else {
        const agency = String((item as { agency?: unknown }).agency ?? '').trim();
        const sub = String((item as { subAgency?: unknown }).subAgency ?? '').trim();
        inside = !!agency && boundary.matches(agency, sub);
        // A bare department cannot rule out a chosen sub-agency, so it is only outside when none was chosen there.
        const top = agency ? profileAgencyIdentity(agency).parentToptier : null;
        if (!inside && (!top || (!sub && boundary.resolved.some((r) => r.parentToptier === top)))) { c.unjudged++; continue; }
      }
      c.judged++;
      if (!inside) { c.outside++; c.outsideBy.add(d.user_email); }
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
