/**
 * GAO bid protest decisions published on gao.gov: feed and decision-page parsing for the daily collector.
 *
 * The mixed Legal Decisions feed requires positive bid-protest evidence in the description.
 * Keep the published URL for fetching and decode only its slug.
 *
 * Everything format-dependent lives in this file. Unknown is never a guess: an item whose link is not a
 * gao.gov decision page is skipped and counted; a page without GAO's "Matter of:" opening is stored as
 * 'unrecognized_page' with no decision_text.
 */
import { createHash } from 'node:crypto';
import { B_NUMBER_RE, extractDecisionText, parseBNumbers, type DecisionRecord } from './dataset';

export const PROTEST_FEED_URL = 'https://www.gao.gov/rss/reportslegal.xml';
export const GAO_ORIGIN = 'https://www.gao.gov';
export const COLLECTOR_SOURCE = 'gao.gov';
export const COLLECTOR_LICENSE = 'us-government-work';
const DECISION_LINK_RE = /^https:\/\/www\.gao\.gov\/products\/([^/?#]+)\/?$/i;
const PROTEST_DESCRIPTION = /\bprotests? the (?:[\w-]+ ){0,6}(?:award|issuance|terms|establishment|cancellation|evaluation)\b|\bchallenges? (?:its|the) (?:[\w-]+ ){0,4}(?:exclusion|evaluation|award|terms)\b/i;

export interface FeedItem {
  url: string;              // canonical decision page, e.g. https://www.gao.gov/products/b-423456.2
  bNumbers?: string[];     // all docket numbers in a multi-number link
  bNumber: string;          // 'B-423456.2', from the link
  title: string;            // as published (normally the protester's name)
  publishedDate: string | null; // YYYY-MM-DD from pubDate as written (not shifted to UTC)
}

function tag(xml: string, name: string): string | null {
  const cdata = xml.match(new RegExp(`<${name}[^>]*><!\\[CDATA\\[([\\s\\S]*?)\\]\\]></${name}>`, 'i'));
  if (cdata) return cdata[1].trim();
  const plain = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i'));
  return plain ? plain[1].trim() : null;
}

export function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

const MONTHS: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};

/** RFC 822 pubDate ("Wed, 18 Nov 2026 07:35:42 -0500") → "2026-11-18", the date as GAO wrote it. */
export function pubDateToIso(s: string | null): string | null {
  const m = s?.match(/(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})/);
  if (!m || !MONTHS[m[2].toLowerCase()]) return null;
  return `${m[3]}-${MONTHS[m[2].toLowerCase()]}-${m[1].padStart(2, '0')}`;
}

/** Parse the feed. Items that are not gao.gov decision pages are skipped and counted, never guessed. */
export function parseProtestFeed(xml: string): { items: FeedItem[]; skipped: number } {
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) ?? [];
  const items: FeedItem[] = [];
  let skipped = 0;
  for (const block of blocks) {
    const link = decodeEntities(tag(block, 'link') ?? '').trim();
    const title = decodeEntities(tag(block, 'title') ?? '').replace(/<[^>]+>/g, '').trim();
    const m = DECISION_LINK_RE.exec(link);
    const description = htmlToText(tag(block, 'description') ?? '').slice(0, 350);
    if (!m || !title || !PROTEST_DESCRIPTION.test(description)) { skipped++; continue; }
    let slug: string;
    try { slug = decodeURIComponent(m[1]); } catch { skipped++; continue; }
    const bNumbers = slug.split(',').map(normalizedBNumber);
    if (!bNumbers.every((number) => B_NUMBER_RE.test(number))) { skipped++; continue; }
    items.push({
      url: link, bNumber: bNumbers[0],
      ...(bNumbers.length > 1 ? { bNumbers } : {}),
      title, publishedDate: pubDateToIso(tag(block, 'pubDate')),
    });
  }
  return { items, skipped };
}

/** Visible text of an HTML page: scripts, styles and tags removed, entities decoded, whitespace collapsed. */
export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  ).replace(/[ \t ]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
}

/** The dedupe key: GAO's B-number (with its .N suffix), upper-cased. Never the URL, whose format can change. */
export function normalizedBNumber(bNumber: string): string {
  return bNumber.trim().toUpperCase();
}

/** Keyed on the normalized B-number, so a changed URL format can never insert the same decision twice. */
export function collectorDecisionId(bNumber: string): string {
  return createHash('sha256').update(`${COLLECTOR_SOURCE}\u0000b:${normalizedBNumber(bNumber)}`).digest('hex').slice(0, 32);
}

/**
 * One decision record from a feed item and its fetched page. The feed supplies the name, identifier and
 * date; the page supplies the text. `fetchedOn` (YYYY-MM-DD) is stored as source_version.
 */
export function buildCollectedRecord(item: FeedItem, html: string, fetchedOn: string): DecisionRecord | null {
  if (!item.publishedDate) return null;
  const text = htmlToText(html);
  const decision = text ? extractDecisionText(text) : null;
  const bNumberField = (item.bNumbers ?? [item.bNumber]).join(', ');
  const { bNumbers, malformed } = parseBNumbers(bNumberField);
  return {
    id: collectorDecisionId(item.bNumber),
    case_name: item.title,
    b_number_field: bNumberField,
    b_numbers: bNumbers,
    primary_b_number: bNumbers.length ? bNumbers[0].slice(0, 8) : null,
    malformed_b_number_tokens: malformed,
    published_date: item.publishedDate,
    source_url: item.url,
    raw_text: text || null,
    decision_text: decision,
    text_status: !text ? 'missing' : decision ? 'decision_found' : 'unrecognized_page',
    raw_fragment_count: text ? 1 : 0,
    text_truncation_suspected: false,
    source_dataset: COLLECTOR_SOURCE,
    source_version: fetchedOn,
    source_license: COLLECTOR_LICENSE,
  };
}
