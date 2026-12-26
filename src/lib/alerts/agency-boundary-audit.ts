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
/**
 * `at` = when it was actually sent (a retry keeps its original alert_date). `count` = items the row says it had.
 * `extraItems` = delivered items the row's `count` does not cover (a briefing's deadlines-this-week). They are
 * judged like `items`, de-duplicated against them, and never change the recorded-vs-counted check.
 * `plays` / `signals` = a briefing's teaming plays and market signals. Each is judged by the opportunity its
 * `sourceId` names. One that names none is `unjudged`: its wording is never used to decide.
 */
export interface DeliveryRow { user_email: string; at: string; surface: string; items: unknown; count?: number | null; extraItems?: unknown; plays?: unknown; signals?: unknown }
export type BuyerById = Map<string, { department: string | null; sub_tier: string | null }>;

/** `<type> alert` from alert_log, `<type> briefing` from briefing_log. */
export const BOUNDARY_SURFACES = ['daily alert', 'daily briefing', 'weekly alert', 'weekly briefing'];

/** `plays` and `signals` are how many were delivered. They are also in `judged`, `outside` and `unjudged`. */
export interface BoundaryCount { customers: number; deliveries: number; judged: number; outside: number; unjudged: number; customersOutside: number; plays: number; signals: number }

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

const objects = (v: unknown): object[] => (Array.isArray(v) ? v.filter((i) => !!i && typeof i === 'object') : []);

const key = (e: string) => String(e ?? '').trim().toLowerCase();

const itemKey = (item: unknown): string => {
  const id = deliveredNoticeId(item);
  if (id) return `id:${id}`;
  const title = (item as { title?: unknown } | null)?.title;
  return typeof title === 'string' && title ? `title:${title}` : '';
};

/** Per surface, before and from `fixedOn` (ISO date or time, inclusive in `after`). Only enforceable profiles count. */
export function auditAgencyBoundary(
  profiles: BoundaryProfile[], deliveries: DeliveryRow[], buyers: BuyerById, fixedOn: string,
): Record<string, { before: BoundaryCount; after: BoundaryCount }> {
  const compiled = new Map(profiles
    .map((p) => [key(p.user_email), compileProfileAgencies(p.agencies, { agenciesSource: p.agencies_source })] as const)
    .filter(([, c]) => c.applied));
  const empty = () => ({ customers: new Set<string>(), outsideBy: new Set<string>(), deliveries: 0, judged: 0, outside: 0, unjudged: 0, plays: 0, signals: 0 });
  const acc: Record<string, { before: ReturnType<typeof empty>; after: ReturnType<typeof empty> }> = {};
  // Every surface reports, so one with no deliveries reads as unmeasured instead of vanishing from the result.
  for (const s of BOUNDARY_SURFACES) acc[s] = { before: empty(), after: empty() };
  for (const d of deliveries) {
    const customer = key(d.user_email);
    const boundary = compiled.get(customer);
    if (!boundary) continue;
    const c = (acc[d.surface] ??= { before: empty(), after: empty() })[d.at >= fixedOn ? 'after' : 'before'];
    c.customers.add(customer);
    c.deliveries++;
    // Hidden matches are logged for the in-app feed badge and are never in the email, so they are not deliveries.
    const items = deliveredItems(d.items).filter((i) => !(i as { hiddenMatch?: unknown }).hiddenMatch);
    // Sent but not recorded: weekly alerts log 5 of up to 15 items.
    // An empty alert is logged as skipped, never sent, so a sent row that recorded nothing is never a clean one.
    const recorded = items.length;
    const counted = d.count ?? 0;
    c.unjudged += recorded === 0 ? Math.max(1, counted) : Math.max(0, counted - recorded);
    const seen = new Set(items.map(itemKey).filter(Boolean));
    const extra = deliveredItems(d.extraItems).filter((i) => {
      const k = itemKey(i);
      if (!k) return true;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    /** true = inside, false = outside, null = cannot tell. */
    const judge = (item: unknown): boolean | null => {
      const buyer = buyers.get(deliveredNoticeId(item) ?? '');
      let inside: boolean;
      if (buyer && (buyer.department || buyer.sub_tier)) inside = boundary.matches(buyer.department, buyer.sub_tier);
      else {
        const o = item as { agency?: unknown; subAgency?: unknown; parentAgency?: unknown };
        let agency = String(o.agency ?? '').trim();
        let sub = String(o.subAgency ?? '').trim();
        const parent = String(o.parentAgency ?? '').trim();
        // A daily briefing item logs the office in `agency` and its department in `parentAgency`.
        if (!sub && parent && agency && parent.toLowerCase() !== agency.toLowerCase()) { sub = agency; agency = parent; }
        inside = !!agency && boundary.matches(agency, sub);
        // A bare department cannot rule out a chosen sub-agency, so it is only outside when none was chosen there.
        const id = agency ? profileAgencyIdentity(agency) : null;
        const isBareDept = Boolean(id?.toptier) && !sub;
        if (!inside && (!id?.parentToptier || (isBareDept && boundary.resolved.some((r) => r.parentToptier === id.toptier)))) {
          return null;
        }
      }
      return inside;
    };
    const tally = (inside: boolean | null) => {
      if (inside === null) { c.unjudged++; return; }
      c.judged++;
      if (!inside) { c.outside++; c.outsideBy.add(customer); }
    };
    const delivered = [...items, ...extra];
    delivered.forEach((item) => tally(judge(item)));
    const plays = objects(d.plays), signals = objects(d.signals);
    c.plays += plays.length;
    c.signals += signals.length;
    for (const p of [...plays, ...signals]) {
      const id = deliveredNoticeId(p);
      tally(id ? judge(delivered.find((i) => deliveredNoticeId(i) === id) ?? { sourceId: id }) : null);
    }
  }
  const out = (c: ReturnType<typeof empty>): BoundaryCount => ({
    customers: c.customers.size, deliveries: c.deliveries, judged: c.judged, outside: c.outside, unjudged: c.unjudged, customersOutside: c.outsideBy.size, plays: c.plays, signals: c.signals,
  });
  return Object.fromEntries(Object.entries(acc).map(([k, v]) => [k, { before: out(v.before), after: out(v.after) }]));
}

/** fail = something outside was delivered since the fix. unmeasured = nothing judged since the fix, or items we could not judge. */
export function boundaryVerdict(after: BoundaryCount): 'pass' | 'fail' | 'unmeasured' {
  if (after.outside > 0) return 'fail';
  return after.judged === 0 || after.unjudged > 0 ? 'unmeasured' : 'pass';
}
