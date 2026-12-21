/**
 * SEO data layer for /opportunity/[slug] — public, indexable pages for every
 * active SAM opportunity. (HigherGov-style programmatic SEO: own the index for
 * "<title> government contract", "<solicitation#>", "who is buying <naics>".)
 *
 * Data discipline (rule #1 + thin-page guard): a page only renders if the opp
 * has REAL content (a title + a meaningful description or SOW). Thin opps are
 * 404'd and kept out of the sitemap — Google penalizes thin pages
 * (`fix/sitemap-gate-thin-subpages`).
 *
 * Source: sam_opportunities (Supabase). Read-only, service-role.
 */
import { cache } from 'react';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { classifyNoticeType } from '@/lib/utils/notice-type';
import { latestLastmod } from './sitemap-xml';

const MIN_BODY = 200; // chars of real description/SOW required to be indexable

export interface SeoOpportunity {
  noticeId: string;
  slug: string;
  title: string;
  solicitationNumber: string | null;
  description: string;
  sowText: string | null;
  naicsCode: string | null;
  pscCode: string | null;
  department: string | null;
  subTier: string | null;
  office: string | null;
  noticeType: string | null;
  setAsideDescription: string | null;
  postedDate: string | null;
  responseDeadline: string | null;
  popState: string | null;
  popCity: string | null;
  uiLink: string | null;
  active: boolean;
  seoSummary: string | null;
  /** Typed award columns — set by the SAM sync only when the award notice carries a winner. */
  awardeeName: string | null;
  awardDate: string | null;
}

export interface SimilarOpportunity {
  slug: string;
  title: string;
  department: string | null;
  noticeType: string | null;
  responseDeadline: string | null;
  naicsCode: string | null;
}

function sb(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}

/**
 * Stable, readable slug for an opportunity: <kebab-title>-<short-notice-id>.
 * The notice_id suffix guarantees uniqueness (titles repeat) and lets us
 * resolve the slug back to the exact row without a title lookup.
 */
export function opportunitySlug(title: string | null, noticeId: string): string {
  const base = (title || 'opportunity')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
  // Last 8 of the notice_id — enough to disambiguate, short in the URL.
  const tail = noticeId.replace(/[^a-z0-9]/gi, '').slice(-8).toLowerCase();
  return `${base || 'opportunity'}-${tail}`;
}

/** Extract the notice_id tail from a slug (the part after the last hyphen). */
function noticeTailFromSlug(slug: string): string {
  const parts = slug.split('-');
  return parts[parts.length - 1] || '';
}

/** True if the opp has enough real content to be a non-thin, indexable page. */
export function isIndexableOpp(o: { title?: string | null; description?: string | null; sow_text?: string | null }): boolean {
  if (!o.title || o.title.trim().length < 8) return false;
  const body = `${o.description || ''} ${o.sow_text || ''}`.trim();
  return body.length >= MIN_BODY;
}

const SLUG_LOOKUP_COLUMNS =
  'notice_id, solicitation_number, title, description, sow_text, naics_code, psc_code, department, sub_tier, office, notice_type, set_aside_description, posted_date, response_deadline, pop_state, pop_city, ui_link, active, seo_summary, awardee_name, award_date';

interface SlugLookupRow {
  notice_id: string;
  solicitation_number: string | null;
  title: string | null;
  description: string | null;
  sow_text: string | null;
  naics_code: string | null;
  psc_code: string | null;
  department: string | null;
  sub_tier: string | null;
  office: string | null;
  notice_type: string | null;
  set_aside_description: string | null;
  posted_date: string | null;
  response_deadline: string | null;
  pop_state: string | null;
  pop_city: string | null;
  ui_link: string | null;
  active: boolean | null;
  seo_summary: string | null;
  awardee_name: string | null;
  award_date: string | null;
}

/**
 * A `title ILIKE` pattern derived from the slug's title words, or null when the
 * slug carries no usable title (placeholder base 'opportunity', or no base).
 *
 * opportunitySlug() lowercases the title and turns every run of [^a-z0-9] into a
 * single '-', so the slug base is exactly the title's [a-z0-9] runs, in order
 * (the last one possibly cut by the 80-char slice). '%w1%w2%…%wn%' therefore
 * matches every title that can produce this slug — a strict SUPERSET filter, and
 * the words contain no LIKE/PostgREST metacharacters. Its only job is to let
 * Postgres use the title trigram index (idx_sam_opps_title_trgm) instead of
 * seq-scanning for the leading-wildcard notice_id suffix.
 */
export function slugTitlePattern(slug: string): string | null {
  const tail = noticeTailFromSlug(slug);
  if (!tail || slug.length <= tail.length + 1) return null;
  const base = slug.slice(0, slug.length - tail.length - 1);
  if (base === 'opportunity') return null; // placeholder — the title may be null
  const words = base.split('-').filter(Boolean);
  if (!words.length || words.some((w) => !/^[a-z0-9]+$/.test(w))) return null;
  return `%${words.join('%')}%`;
}

/**
 * Resolve a slug → the full opportunity, or null if not found / thin.
 *
 * Wrapped in React cache(): /opportunity/[slug] calls this from BOTH
 * generateMetadata and the page; Next documents cache() as the way to share one
 * fetch between them within a render (metadata-and-og-images.md, "Memoizing data
 * requests"). Outside a React server render cache() is a passthrough.
 */
export const getOpportunityBySlug = cache(async function getOpportunityBySlug(
  slug: string,
): Promise<SeoOpportunity | null> {
  const client = sb();
  if (!client) return null;
  const tail = noticeTailFromSlug(slug);
  if (!tail || tail.length < 6) return null;

  // Candidates = notice_id ending in the slug tail (8 alnum chars); the exact
  // slug is re-verified in JS below.
  //
  // 1) Index-assisted: AND a title predicate from the slug words, so the title
  //    trigram index narrows the scan (the notice_id suffix ILIKE alone can't
  //    use the btree and seq-scanned the whole table — 14% of prod DB time).
  // 2) Fallback: the ORIGINAL notice_id-only query, unchanged, when (1) yields
  //    no exact match (placeholder title, Unicode case-folding edge cases), so the
  //    set of slugs that resolve is identical to before. Cost note: a slug that
  //    matches NOTHING (404 / stale links) still pays the original seq scan via
  //    this fallback. Measure that share in pg_stat_statements: calls of the
  //    notice_id-only shape vs calls of the title+notice_id shape.
  const pattern = slugTitlePattern(slug);
  let row: SlugLookupRow | null = null;
  if (pattern) {
    const { data, error } = await client
      .from('sam_opportunities')
      .select(SLUG_LOOKUP_COLUMNS)
      .ilike('title', pattern)
      .ilike('notice_id', `%${tail}`)
      .limit(5);
    if (!error && data?.length) {
      row = (data as unknown as SlugLookupRow[]).find((r) => opportunitySlug(r.title, r.notice_id) === slug) || null;
    }
  }
  if (!row) {
    const { data, error } = await client
      .from('sam_opportunities')
      .select(SLUG_LOOKUP_COLUMNS)
      .ilike('notice_id', `%${tail}`)
      .limit(5);
    // A read FAILURE is not "this opportunity does not exist". Returning null here 404'd real
    // pages whenever Supabase hiccuped, and ISR held each false 404 for a day. Throw instead: the
    // route answers 5xx (not cached), and the next request retries. (Same rule as the contractor
    // routes, 2026-11-12.) The index-assisted query above may fail soft: this fallback re-reads.
    if (error) throw new Error(`opportunity lookup failed for ${slug}: ${error.message}`);
    if (!data?.length) return null;
    row = (data as unknown as SlugLookupRow[]).find((r) => opportunitySlug(r.title, r.notice_id) === slug) || null;
  }
  if (!row || !isIndexableOpp(row)) return null;

  return {
    noticeId: row.notice_id,
    slug,
    title: row.title as string, // isIndexableOpp guarantees a title
    solicitationNumber: row.solicitation_number || null,
    description: row.description || '',
    sowText: row.sow_text || null,
    naicsCode: row.naics_code || null,
    pscCode: row.psc_code || null,
    department: row.department || null,
    subTier: row.sub_tier || null,
    office: row.office || null,
    noticeType: row.notice_type || null,
    setAsideDescription: row.set_aside_description || null,
    postedDate: row.posted_date || null,
    responseDeadline: row.response_deadline || null,
    popState: row.pop_state || null,
    popCity: row.pop_city || null,
    uiLink: row.ui_link || null,
    active: !!row.active,
    seoSummary: row.seo_summary || null,
    awardeeName: (row.awardee_name || '').trim() || null,
    awardDate: row.award_date || null,
  };
});

/** LIKE pattern matching strings of at least `n` characters (PostgREST: `*` is `%`). */
const atLeast = (n: number) => `${'_'.repeat(n)}*`;

/** Related links only consider notices posted within this many days (bounds the scan). */
export const RELATED_WINDOW_DAYS = 365;
/** Rows read per scope = limit × this, so the in-JS thin/open checks still fill the list. */
const RELATED_OVERFETCH = 4;

export interface RelatedOpenOpportunities {
  /** Which scope produced the list: same NAICS first, then the same department. */
  scope: 'naics' | 'agency';
  items: SimilarOpportunity[];
}

/**
 * Related OPEN opportunities — the internal-link web, and the next step a visitor on a CLOSED
 * notice actually wants. `active` does not mean open (see opportunityStatus), so the old
 * "Similar Active Opportunities" block could link a past-deadline notice under an "active"
 * heading. Scope (NAICS/department), open-ness and a recent posted_date window are applied IN
 * THE QUERY, before the limit, so a big NAICS full of closed notices cannot starve the list
 * (filter, then rank). The JS pass re-checks open-ness to the second (the query is day-grained)
 * and applies the description-length part of the thin gate.
 *
 * Cost (2026-11-21): the description-length gate used to run in SQL as a 200-wildcard LIKE,
 * which de-TOASTs the large description of every candidate row; on big NAICS codes that hit
 * the statement timeout (1,725 events / 24h). It now runs here on an over-fetched, bounded
 * batch of RELATED_WINDOW_DAYS.
 *
 * A read error on one scope is logged and the next scope (department) is still tried. Returns
 * null when nothing could be read or nothing qualifies — the page then renders no block. A read
 * error is never presented as "no related opportunities".
 */
export async function getRelatedOpenOpportunities(
  opp: Pick<SeoOpportunity, 'noticeId' | 'naicsCode' | 'department'>,
  limit = 6,
  now: Date = new Date(),
): Promise<RelatedOpenOpportunities | null> {
  const client = sb();
  if (!client) return null;
  const today = now.toISOString().slice(0, 10);
  const postedFloor = new Date(now.getTime() - RELATED_WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);

  const scopes: Array<{ scope: 'naics' | 'agency'; column: string; value: string | null }> = [
    { scope: 'naics', column: 'naics_code', value: opp.naicsCode },
    { scope: 'agency', column: 'department', value: opp.department },
  ];
  for (const sc of scopes) {
    if (!sc.value) continue;
    const { data, error } = await client
      .from('sam_opportunities')
      .select('notice_id, title, description, department, notice_type, response_deadline, naics_code')
      .eq('active', true)
      .eq(sc.column, sc.value)
      .neq('notice_id', opp.noticeId)
      .gte('posted_date', postedFloor)
      .or(`response_deadline.gte.${today},response_deadline.is.null`)
      .or('notice_type.is.null,notice_type.not.ilike.*award*')
      .like('title', atLeast(8))
      .order('posted_date', { ascending: false })
      .limit(limit * RELATED_OVERFETCH);
    if (error) {
      // A related-links block must not take the page down; log it so a broken column is visible,
      // then try the next (department) scope rather than dropping the whole block.
      console.error(`[seo/opportunities] related-open (${sc.scope}) read failed:`, error.message);
      continue;
    }
    const items = (data ?? [])
      .filter((r) => r.title && r.title.trim().length >= 8)
      // Description alone reaching MIN_BODY is a subset of isIndexableOpp: never links a 404.
      .filter((r) => (r.description || '').trim().length >= MIN_BODY)
      .filter((r) => opportunityStatus(r, now) === 'open')
      .slice(0, limit)
      .map((r) => ({
        slug: opportunitySlug(r.title, r.notice_id),
        title: r.title,
        department: r.department || null,
        noticeType: r.notice_type || null,
        responseDeadline: r.response_deadline || null,
        naicsCode: r.naics_code || null,
      }));
    if (items.length > 0) return { scope: sc.scope, items };
  }
  return null;
}

export type OpportunityStatus = 'open' | 'closed' | 'awarded';

/**
 * What a notice IS right now. `active` in sam_opportunities does not mean "open": measured
 * 2026-11-12, 19,182 of 28,010 indexable active rows were past their response deadline and 531
 * were award notices. The sitemap and the page must not present those as open solicitations.
 */
export function opportunityStatus(
  o: { notice_type?: string | null; response_deadline?: string | null; active?: boolean | null },
  now: Date = new Date(),
): OpportunityStatus {
  if (o.notice_type && /award/i.test(o.notice_type)) return 'awarded';
  if (o.response_deadline) {
    const d = new Date(o.response_deadline);
    if (!Number.isNaN(d.getTime()) && d.getTime() < now.getTime()) return 'closed';
    if (!Number.isNaN(d.getTime()) && d.getTime() >= now.getTime()) {
      // SAM archived it (active=false) — no longer accepting responses even if the deadline is
      // still in the future (cancelled / archived early). Never call an archived notice open.
      if (o.active === false) return 'closed';
      return 'open';
    }
  }
  // A missing deadline is not automatically open. Respondable types (solicitation,
  // sources sought) stay open under #1557. Award / justification / presolicitation /
  // special notice have nothing to submit and must not be labelled open.
  if (o.active === false) return 'closed';
  if (!o.response_deadline && classifyNoticeType(o.notice_type).respondability === 'none') return 'closed';
  if (!o.response_deadline) return 'open';
  return 'closed';
}

function fmtUtcDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? null
    : d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
}

/**
 * The status banner a page shows. Every clause is a fact from the row: "responses were due"
 * only with a real deadline, "awarded to" only when the award notice names the winner. An
 * award notice without a named winner says so plainly instead of guessing one.
 */
export function opportunityStatusLabel(
  o: { notice_type?: string | null; response_deadline?: string | null; active?: boolean | null;
       awardee_name?: string | null; award_date?: string | null },
  now: Date = new Date(),
): { status: OpportunityStatus; label: string } {
  const status = opportunityStatus(o, now);
  if (status === 'awarded') {
    const winner = (o.awardee_name || '').trim();
    const on = fmtUtcDate(o.award_date);
    return {
      status,
      label: winner ? `Awarded to ${winner}${on ? ` on ${on}` : ''}` : 'Award notice',
    };
  }
  if (status === 'closed') {
    const due = fmtUtcDate(o.response_deadline);
    const pastDue = due && new Date(o.response_deadline!).getTime() < now.getTime();
    const noDeadlineNotRespondable = !o.response_deadline && o.active !== false
      && classifyNoticeType(o.notice_type).respondability === 'none';
    return {
      status,
      label: pastDue
        ? `Closed — responses were due ${due}`
        : noDeadlineNotRespondable
          ? 'Not open for responses — no deadline is recorded on this notice type'
          : 'Closed — this notice has been archived on SAM.gov',
    };
  }
  return { status, label: 'Open for responses' };
}

export interface OpportunitySitemapRow {
  slug: string;
  status: Exclude<OpportunityStatus, 'closed'>;
  /** Latest of posted_date / seo_enriched_at — both change what the page renders. */
  lastModified: string | null;
}

export interface ClosedOpportunitySitemapRow {
  slug: string;
  status: 'closed';
  /** The response deadline — the page states it ("responses were due …"). */
  responseDeadline: string;
  lastModified: string | null;
}

// Description-half keyset page. Small, like SOW_PAGE: 1,000-row keyset pages still hit the
// statement timeout ("(description) page 1..7", 2026-12-21). Must stay <= PostgREST max-rows (1,000).
const PAGE = 250;
// The sow half: notice_id range edges (SAM ids are 32 lowercase hex; null = unbounded, so any id,
// hex or not, falls in exactly one bucket) and a small keyset page, so no statement scans far.
const SOW_BUCKETS: ReadonlyArray<string | null> = [null, ...'123456789abcdef'.split(''), null];
const SOW_PAGE = 250;

type SitemapSourceRow = {
  notice_id: string; title: string | null; notice_type: string | null; active?: boolean | null;
  response_deadline: string | null; posted_date: string | null; seo_enriched_at: string | null;
};
// The PostgREST filter builder, without spelling out supabase-js's generics.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Filterable = any;

/**
 * Read every non-thin sam_opportunities row matching `scope`, paged past PostgREST's 1,000-row
 * clip.
 *
 * Cost shape: the thin test runs IN POSTGRES as a LIKE over N single-char wildcards, so the
 * 2 KB descriptions and 20 KB sow_text never leave the database (pulling them for ~40K rows
 * would be ~800 MB per build). Rows whose description is short qualify only if sow_text alone
 * reaches MIN_BODY — a strict SUBSET of isIndexableOpp(), so a sitemap can never assert a
 * page the renderer would 404.
 *
 * The description half is keyset-paged by notice_id (PAGE rows) and throws on any read error:
 * the caller answers 503, never an empty or partial family.
 * The sow half is a SUPPLEMENT and is read in SOW_BUCKETS notice_id ranges, keyset-paged by
 * SOW_PAGE: its `NOT description LIKE … AND sow_text LIKE …` test matches sparse rows, so one
 * unbounded `ORDER BY notice_id LIMIT 1000` walked most of the table and hit the statement timeout
 * ("(sow) page 0", 2026-11-18 → 2026-12-13), turning the whole sitemap into a 503. The buckets
 * partition the id space (first unbounded below, last unbounded above), so the set that qualifies
 * is unchanged. A failed bucket is logged and skipped; the description half is always kept.
 */
async function drainIndexable(
  client: SupabaseClient,
  label: string,
  select: string,
  scope: (q: Filterable) => Filterable,
): Promise<SitemapSourceRow[]> {
  const base = (): Filterable => scope(client.from('sam_opportunities').select(select).like('title', atLeast(8)));
  // Keyset, not OFFSET: `OFFSET 8000` made Postgres re-walk every earlier match, so late pages
  // hit the statement timeout ("(description) page 8", 2026-12-13). `notice_id > last` starts each
  // page where the previous one ended; the qualifying set and its order are unchanged.
  async function drain(thin: (q: Filterable) => Filterable, part: string): Promise<SitemapSourceRow[]> {
    const rows: SitemapSourceRow[] = [];
    let cursor: string | null = null;
    for (let n = 0; ; n++) {
      let q = thin(base());
      if (cursor) q = q.gt('notice_id', cursor);
      const { data, error } = await q.order('notice_id', { ascending: true }).limit(PAGE);
      if (error) throw new Error(`${label} (${part}) page ${n}: ${error.message}`);
      const page = (data ?? []) as SitemapSourceRow[];
      rows.push(...page);
      if (page.length < PAGE) break;
      cursor = page[page.length - 1].notice_id;
      if (rows.length > 200_000) throw new Error(`${label} (${part}): runaway pagination`);
    }
    return rows;
  }

  async function drainSow(): Promise<SitemapSourceRow[]> {
    const rows: SitemapSourceRow[] = [];
    const failures: string[] = [];
    for (let b = 0; b < SOW_BUCKETS.length - 1; b++) {
      const lo = SOW_BUCKETS[b];
      const hi = SOW_BUCKETS[b + 1];
      let cursor: string | null = null;
      try {
        for (let n = 0; ; n++) {
          let q = base().not('description', 'like', atLeast(MIN_BODY)).like('sow_text', atLeast(MIN_BODY));
          if (cursor) q = q.gt('notice_id', cursor);
          else if (lo) q = q.gte('notice_id', lo);
          if (hi) q = q.lt('notice_id', hi);
          const { data, error } = await q.order('notice_id', { ascending: true }).limit(SOW_PAGE);
          if (error) throw new Error(`bucket ${lo ?? ''}..${hi ?? ''} page ${n}: ${error.message}`);
          const page = (data ?? []) as SitemapSourceRow[];
          rows.push(...page);
          if (page.length < SOW_PAGE) break;
          cursor = page[page.length - 1].notice_id;
          if (rows.length > 200_000) throw new Error('runaway pagination');
        }
      } catch (err) {
        failures.push(err instanceof Error ? err.message : String(err));
      }
    }
    if (failures.length) {
      // Logged, not thrown: the description half still publishes (200), never a 503 for a supplement.
      console.error(
        `[sitemap] ${label} (sow): ${failures.length} of ${SOW_BUCKETS.length - 1} buckets unavailable; listing description-qualified rows plus ${rows.length} sow rows read. ${failures.join(' | ')}`,
      );
    }
    return rows;
  }

  const [byDescription, bySow] = await Promise.all([
    drain((q) => q.like('description', atLeast(MIN_BODY)), 'description'),
    drainSow(),
  ]);

  const seen = new Set<string>();
  const out: SitemapSourceRow[] = [];
  for (const r of [...byDescription, ...bySow]) {
    if (seen.has(r.notice_id)) continue;
    seen.add(r.notice_id);
    if (!r.title || r.title.trim().length < 8) continue; // mirror isIndexableOpp's trim
    out.push(r);
  }
  return out;
}

/**
 * Every sitemap-worthy active opportunity that is OPEN or AWARDED.
 * Closed notices are listed in their own child (getClosedOpportunitySitemapEntries →
 * sitemap-opportunities-closed.xml), so Search Console reports them separately.
 *
 * Replaces getOpportunitySlugsForSitemap(45000), which asked for 45,000 rows in ONE request:
 * PostgREST clipped it to 1,000, the thin filter left 798, and the error was never checked.
 */
export async function getOpportunitySitemapEntries(now: Date = new Date()): Promise<OpportunitySitemapRow[]> {
  const client = sb();
  if (!client) throw new Error('opportunity sitemap: no Supabase client');
  const today = now.toISOString().slice(0, 10);
  const statusOr = `response_deadline.gte.${today},response_deadline.is.null,notice_type.ilike.*award*`;
  const rows = await drainIndexable(
    client,
    'opportunity sitemap',
    'notice_id, title, notice_type, response_deadline, posted_date, seo_enriched_at',
    (q) => q.eq('active', true).or(statusOr),
  );
  const out: OpportunitySitemapRow[] = [];
  for (const r of rows) {
    const status = opportunityStatus(r, now);
    if (status === 'closed') continue; // the date filter is day-grained; this is exact
    out.push({
      slug: opportunitySlug(r.title, r.notice_id),
      status,
      lastModified: latestLastmod([r.posted_date, r.seo_enriched_at], now),
    });
  }
  return out;
}

/** How far back closed notices are listed. Old solicitation numbers are still searched. */
export const CLOSED_SITEMAP_WINDOW_MONTHS = 24;

/**
 * Closed notices for sitemap-opportunities-closed.xml (2026-11-17).
 *
 * WHY THEY WERE EXCLUDED, AND WHY LISTING THEM IS NOW SAFE. On 2026-11-12 closed notices were
 * dropped from the sitemap because `active` ≠ open (19,182 of 28,010 indexable active rows were
 * past their deadline): advertising them presented dead solicitations as live ones. The page
 * now states the status as a fact from the row — "Closed — responses were due <date>", or
 * "archived" for active=false — and leads to related OPEN notices. Listed under that label, a
 * closed notice is an honest record, which is what a search for an old solicitation number wants.
 *
 * Scope: non-thin, NOT an award notice, response deadline in the past and within the last
 * CLOSED_SITEMAP_WINDOW_MONTHS. Active AND archived (active=false) rows: the page route renders
 * either (getOpportunityBySlug has no `active` filter). Rows with no deadline are left out —
 * the page could not say when responses were due. Disjoint from the open/awarded child, which
 * requires deadline ≥ today, no deadline, or an award notice.
 *
 * Size cap, explicit: Google allows `limit` (SITEMAP_URL_LIMIT) URLs per file. If the window
 * holds more, the MOST RECENT deadlines are kept and the cut is returned (`dropped`) and logged
 * — never a silent slice.
 */
export async function getClosedOpportunitySitemapEntries(
  now: Date = new Date(),
  limit = 50_000,
): Promise<{ rows: ClosedOpportunitySitemapRow[]; dropped: number }> {
  const client = sb();
  if (!client) throw new Error('closed opportunity sitemap: no Supabase client');
  const windowStart = new Date(now);
  windowStart.setUTCMonth(windowStart.getUTCMonth() - CLOSED_SITEMAP_WINDOW_MONTHS);
  const rows = await drainIndexable(
    client,
    'closed opportunity sitemap',
    'notice_id, title, notice_type, active, response_deadline, posted_date, seo_enriched_at',
    (q) => q
      .lt('response_deadline', now.toISOString())
      .gte('response_deadline', windowStart.toISOString())
      .or('notice_type.is.null,notice_type.not.ilike.*award*'),
  );

  const closed: ClosedOpportunitySitemapRow[] = [];
  for (const r of rows) {
    if (!r.response_deadline) continue;
    if (opportunityStatus(r, now) !== 'closed') continue; // exact re-check of the query
    const due = new Date(r.response_deadline);
    if (Number.isNaN(due.getTime()) || due.getTime() < windowStart.getTime()) continue;
    closed.push({
      slug: opportunitySlug(r.title, r.notice_id),
      status: 'closed',
      responseDeadline: due.toISOString(),
      lastModified: latestLastmod([r.posted_date, r.seo_enriched_at], now),
    });
  }
  // Newest deadline first; the ISO strings sort lexically.
  closed.sort((a, b) => (a.responseDeadline < b.responseDeadline ? 1 : a.responseDeadline > b.responseDeadline ? -1 : 0));
  const dropped = Math.max(0, closed.length - limit);
  if (dropped > 0) {
    console.warn(
      `[seo/opportunities] closed sitemap: ${closed.length} eligible, keeping the ${limit} most recent deadlines (${dropped} older left out)`,
    );
  }
  return { rows: closed.slice(0, limit), dropped };
}
