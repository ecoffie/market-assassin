/**
 * Worked outcomes: one customer's story, told in four short paragraphs:
 * Before → Found → Did → Where it stands. getmindy.ai only, one short page per outcome, never a
 * logo carousel.
 *
 * Rules (Eric's worked-outcomes note, 2026-11-27), enforced by isPublishable() and the tests:
 *   1. The order is Before → Found → Did → Where it stands.
 *   2. Specifics or it doesn't run: at least one named office, contract, amount or date.
 *   3. Never claim an award that can't be verified: a "won" outcome needs an award record with a link.
 *   4. What Mindy found is kept separate from what the person did (two fields, two paragraphs).
 *   5. Written permission before publishing, PER SURFACE (live session, YouTube, website, LinkedIn).
 *      Permission for one surface is not permission for another; this site needs `website`.
 *   6. Nothing given in exchange for the story.
 *
 * The registry ships EMPTY, so /customers/outcomes/<slug> is 404 for every slug until a story has
 * written website permission. The one placeholder (./worked-outcomes-placeholder.ts) renders only on
 * the noindex design-fixture page.
 */

export type OutcomeStage = 'won' | 'submitted' | 'pursuing' | 'learned';
export type PermissionSurface = 'live_session' | 'youtube' | 'website' | 'linkedin';
export type PermissionStatus = 'none' | 'asked' | 'granted';

export const PERMISSION_SURFACES: readonly PermissionSurface[] = ['live_session', 'youtube', 'website', 'linkedin'];

export interface SurfacePermission {
  status: PermissionStatus;
  /** Where the WRITTEN permission is kept (e.g. "email thread, Eric's inbox"); never the email itself. Required when granted. */
  reference?: string;
}

export interface WorkedOutcome {
  slug: string;
  /** One line a reader understands without context. */
  headline: string;
  /** "A 12-person cybersecurity firm in Virginia". Shown unless the website permission names them. */
  descriptor: string;
  /** Shown only when the website permission says the customer may be named. */
  companyName?: string;
  namedOnWebsite?: boolean;

  /** Capture: what they believed before (paragraph 1, Before). */
  beliefBefore: string;
  /** Capture: the specific thing Mindy found (paragraph 2, Found). Mindy's part only. */
  specificFinding: string;
  /** The specifics that make it real; at least one is required (rule 2). */
  specifics: { office?: string; contract?: string; amount?: string; date?: string };
  /** What the person did with it (paragraph 3, Did). Their part only (rule 4). */
  whatTheyDid: string;
  /** Paragraph 4. A "won" stage needs a linked award record in `sources` (rule 3). */
  whereItStands: { stage: OutcomeStage; detail: string };
  sources: { label: string; url?: string; kind?: 'award_record' | 'customer_statement' | 'other' }[];

  /** Capture: permission per surface (rule 5). */
  permission: Record<PermissionSurface, SurfacePermission>;
  /** Rule 6: nothing was given in exchange for the story. */
  consideration: 'none';
  /** Capture: the 60-day follow-up (internal; never shown). */
  followUp: { afterDays: 60; done: boolean };
}

export const OUTCOME_STAGE_LABEL: Record<OutcomeStage, string> = {
  won: 'Won',
  submitted: 'Submitted',
  pursuing: 'Pursuing',
  learned: 'What we learned',
};

/** "Four short paragraphs": each one stays under this many characters. */
export const MAX_PARAGRAPH_CHARS = 600;

export function noPermission(): Record<PermissionSurface, SurfacePermission> {
  return { live_session: { status: 'none' }, youtube: { status: 'none' }, website: { status: 'none' }, linkedin: { status: 'none' } };
}

/** Written permission for this one surface. Another surface's permission never counts. */
export function hasPermission(o: WorkedOutcome, surface: PermissionSurface): boolean {
  const p = o.permission[surface];
  return p.status === 'granted' && !!p.reference && p.reference.trim().length > 0;
}

/** Why a story can't run on getmindy.ai yet (empty = publishable). */
export function publishBlockers(o: WorkedOutcome): string[] {
  const out: string[] = [];
  if (!hasPermission(o, 'website')) out.push('no written permission for the website');
  if (!Object.values(o.specifics).some((v) => !!v && v.trim().length > 0)) out.push('no specifics (office, contract, amount or date)');
  if (o.whereItStands.stage === 'won' && !o.sources.some((s) => s.kind === 'award_record' && !!s.url)) {
    out.push('claims a win without a linked award record');
  }
  if (o.consideration !== 'none') out.push('something was given in exchange');
  for (const [k, v] of [['Before', o.beliefBefore], ['Found', o.specificFinding], ['Did', o.whatTheyDid], ['Where it stands', o.whereItStands.detail]] as const) {
    if (!v.trim()) out.push(`${k} is empty`);
    else if (v.length > MAX_PARAGRAPH_CHARS) out.push(`${k} is longer than a short paragraph`);
  }
  if (o.sources.length === 0) out.push('no sources');
  return out;
}

export function isPublishable(o: WorkedOutcome): boolean {
  return publishBlockers(o).length === 0;
}

/** The name to show: the company only when the website permission includes being named. */
export function displayName(o: WorkedOutcome): string {
  return o.namedOnWebsite && hasPermission(o, 'website') && o.companyName ? o.companyName : o.descriptor;
}

/**
 * Stories approved for getmindy.ai. EMPTY until Eric has a customer's written website permission.
 * The tests refuse any entry that is not publishable.
 */
export const WORKED_OUTCOMES: readonly WorkedOutcome[] = [];

export function publishedOutcomes(): WorkedOutcome[] {
  return WORKED_OUTCOMES.filter(isPublishable);
}

export function publishedOutcome(slug: string): WorkedOutcome | null {
  return publishedOutcomes().find((o) => o.slug === slug) ?? null;
}
