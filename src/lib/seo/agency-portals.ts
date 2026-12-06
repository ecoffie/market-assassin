/**
 * How an agency page presents its directory of procurement portals (src/data/agency-procurement-sources.json via the
 * generated agencies-seo.ts). A directory entry is "where to look", never a feed Mindy ingests, and it is described by
 * what the entry itself records:
 *   - posts:        listsOpps true: the portal lists opportunities (subcontracts / bids) itself.
 *   - sam_routed:   access 'sam-routed': the buyer posts to SAM.gov, which Mindy already covers.
 *   - registration: listsOpps false + access 'registration': a vendor registry, no public listings.
 *   - information:  anything else with listsOpps false (e.g. a small-business office page): information only.
 *   - unverified:   older entries that record neither field: shown without claiming they post opportunities.
 */
export type PortalKind = 'posts' | 'sam_routed' | 'registration' | 'information' | 'unverified';

export interface PortalEntry {
  name: string;
  url: string;
  type?: string;
  notes?: string;
  listsOpps?: boolean | null;
  access?: string | null;
}

export function classifyPortal(p: PortalEntry): PortalKind {
  if (p.access === 'sam-routed') return 'sam_routed';
  if (p.listsOpps === true) return 'posts';
  if (p.listsOpps === false) return p.access === 'registration' ? 'registration' : 'information';
  return 'unverified';
}

export const PORTAL_GROUPS: ReadonlyArray<{ kind: PortalKind; heading: string; blurb: string }> = [
  { kind: 'posts', heading: 'Portals that post opportunities', blurb: 'These list opportunities (often subcontracts) you won’t find on SAM.gov. Registration may be needed to bid.' },
  { kind: 'unverified', heading: 'Other agency portals', blurb: 'Agency channels to check; we have not verified what each one lists.' },
  { kind: 'registration', heading: 'Vendor registration only', blurb: 'Register here to be considered; these do not publish open opportunities.' },
  { kind: 'sam_routed', heading: 'Routes to SAM.gov', blurb: 'This buyer posts its opportunities on SAM.gov, which Mindy already covers.' },
  { kind: 'information', heading: 'Information', blurb: 'Useful contacts and guidance; not a place where opportunities are posted.' },
];

export function groupPortals<T extends PortalEntry>(list: T[]): Array<{ kind: PortalKind; heading: string; blurb: string; items: T[] }> {
  return PORTAL_GROUPS
    .map((g) => ({ ...g, items: list.filter((p) => classifyPortal(p) === g.kind) }))
    .filter((g) => g.items.length > 0);
}

import { resolveForecastAgencyIdentity } from '@/lib/forecasts/agency-identity';

/** Feeds Mindy ingests for EVERY agency (never a directory entry). */
export const MINDY_ALWAYS_INGESTED = ['SAM.gov', 'recompete signals from expiring contracts'] as const;

/**
 * What Mindy actually ingests for THIS agency: SAM.gov and recompete signals always; agency forecasts only when the
 * agency resolves to a forecast publisher we hold (src/lib/forecasts/agency-identity.ts), labelled when partial.
 */
export function mindyFeedsFor(agency: { name: string; abbreviation?: string }): string[] {
  const id = resolveForecastAgencyIdentity(agency.name) ?? (agency.abbreviation ? resolveForecastAgencyIdentity(agency.abbreviation) : null);
  const feeds: string[] = [MINDY_ALWAYS_INGESTED[0]];
  if (id && id.codes.length > 0 && id.coverage !== 'none') {
    feeds.push(id.coverage === 'partial' ? 'agency forecasts (some components)' : 'agency forecasts');
  }
  feeds.push(MINDY_ALWAYS_INGESTED[1]);
  return feeds;
}
