import { formatAgencyDisplay } from '@/lib/mindy/agency-display';

/** One listing from the customer's own sent alert (`alert_log.opportunities_data`). */
export interface AlertListing { title?: string | null; agency?: string | null; deadline?: string | null }

const MAX_TITLE = 80;
const shortTitle = (raw: string) => (raw.length <= MAX_TITLE ? raw : `${raw.slice(0, MAX_TITLE).replace(/\s+\S*$/, '')}...`);

/**
 * The card's line about the customer's own market: one listing from their latest alert that is still open today, with
 * its title, buyer and due date copied from the record (no model writes it). Rotates by day and by refresh. A listing
 * with no title, no due date or a past due date is never used, nor is one shown recently; null when none is left.
 */
export function insightFromAlert(listings: unknown, today: string, rotateSeed = 0, recentQuotes: string[] = []): { quote: string; format: string } | null {
  const open = (Array.isArray(listings) ? (listings as AlertListing[]) : []).flatMap((l) => {
    const title = String(l?.title ?? '').replace(/\s+/g, ' ').trim();
    const due = /^\d{4}-\d{2}-\d{2}/.exec(String(l?.deadline ?? ''))?.[0];
    if (!title || !due || due < today) return [];
    return [{ title, due, agency: String(l?.agency ?? '').trim() }];
  });
  if (open.length === 0) return null;
  for (let i = 0; i < open.length; i++) {
    const pick = open[(dateSeed(today) + rotateSeed + i) % open.length];
    const due = new Date(`${pick.due}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    const quote = `Due ${due}: ${shortTitle(pick.title)}${pick.agency ? `, ${formatAgencyDisplay(pick.agency)}` : ''}`;
    if (!isSimilarToRecent(quote, recentQuotes)) return { quote, format: 'fragment' };
  }
  return null;
}

export function dateSeed(yyyyMmDd: string): number {
  const date = new Date(`${yyyyMmDd}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return 0;
  const start = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  return Math.floor((date.getTime() - start.getTime()) / 86_400_000);
}

export function isSimilarToRecent(quote: string, recentQuotes: string[]): boolean {
  const normalized = normalizeQuote(quote);
  if (!normalized) return false;
  return recentQuotes.some((recent) => {
    const other = normalizeQuote(recent);
    if (!other) return false;
    if (normalized === other) return true;
    return normalized.includes(other) || other.includes(normalized);
  });
}

function normalizeQuote(quote: string): string {
  return quote
    .toLowerCase()
    .replace(/\$?\d+(?:\.\d+)?\s*[bmk]?\b/g, '#')
    .replace(/[^a-z0-9#]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Podcast-guest content is never shown on the dashboard insight card (Eric, 2026-11-27). */
export function isPodcastSource(source: unknown): boolean {
  return typeof source === 'string' && /podcast/i.test(source);
}

/**
 * The insight card's last-resort line when no briefing or data insight is available. True and non-numeric on
 * purpose: a number shown to a customer needs a source, and this line has none.
 */
export const STATIC_FALLBACK_QUOTE = "Responding early to sources sought and RFIs gets you on the buyer's radar before the solicitation.";

/**
 * General lines for a user with no profile or no matches today, rotated by date. Not the customer's data, and no
 * figures: the old list stated "3,000+ a week", "$183B in FY25" and "40% of FY26" with no source behind them.
 */
export const PROFILE_LESS_QUOTES: ReadonlyArray<{ quote: string; format: string }> = [
  { quote: 'New federal opportunities post every business day. Your matches change daily.', format: 'sentence' },
  { quote: 'Set-asides reserve some contracts for small businesses only. Check each notice for one.', format: 'sentence' },
  { quote: 'Why do most small businesses miss their first federal bid?', format: 'question' },
  { quote: 'The agency wants you. They just don\'t know your name yet.', format: 'contrarian' },
  { quote: 'Sources Sought windows decide who gets shortlisted.', format: 'sentence' },
  { quote: 'Read the evaluation criteria first. They tell you what wins.', format: 'sentence' },
  { quote: 'Your NAICS profile is your federal calling card.', format: 'fragment' },
];
