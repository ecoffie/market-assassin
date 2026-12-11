/**
 * Map the war.gov contract-announcement archive into dod_contract_announcements + dod_contract_awards rows.
 *
 * Primary input: the archived pages (docs/research/dod-announcements/raw/FY*.jsonl.gz, one page per line with its
 * paragraphs), every award paragraph parsed by parse.ts (contractors with locations, amount, contract numbers, buying
 * command, work location, completion date). Fallback only: awards.csv.gz (the text before each paragraph's first comma).
 * Both use the same deterministic ids as ingest.ts:
 *
 *   announcement id = sha(`accepted:message:<message_id>`), one synthetic announcement per (date, article_id),
 *                     message_id `<war-gov-archive.<article_id>.<date>@archive.invalid>`;
 *   award id        = sha(`<announcement id>:<ordinal>`), ordinal = the paragraph's index on the archived page.
 *
 * So a re-run updates the same rows, and a page loaded from either input gets the same ids (the CSV's `para` is the
 * page index). Unknown stays null: a CSV-only row has no completion date, location or contracting activity, and a
 * multiple-award row whose firms are not named keeps `contractors` empty.
 */
import { createHash } from 'node:crypto';
import { contractNumbers, hyphenatedContractNumber, isSolicitationNumber, otherContractNumbers, parseParagraph, PARSER_VERSION, type Contractor } from './parse';
import type { AnnouncementRow, AwardRow } from './ingest';

export const ARCHIVE_CSV_VERSION = 'dod-archive-csv-v1';
export const ARCHIVE_RAW_VERSION = `${PARSER_VERSION}+archive`;

export interface ArchiveCsvRow {
  date: string;
  article_id: string;
  service: string;
  para: string;
  company: string;
  amount: string;
  kind: string;
  piid: string;
  all_piids: string;
}

/** Raw archived pages keyed by `${date}|${article_id}`: the page's paragraphs in order. */
export type RawPages = Map<string, string[]>;

export interface ArchiveMapped {
  announcements: AnnouncementRow[];
  awardsByAnnouncement: Map<string, AwardRow[]>;
  skipped: Array<{ line: number; reason: string }>;
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 32);

export const archiveMessageId = (date: string, articleId: string) => `<war-gov-archive.${articleId}.${date}@archive.invalid>`;
export const archiveAnnouncementId = (date: string, articleId: string) => sha(`accepted:message:${archiveMessageId(date, articleId)}`);
export const archiveAwardId = (announcementId: string, ordinal: number) => sha(`${announcementId}:${ordinal}`);

/**
 * "SP470126D0035" -> "SP4701-26-D-0035" (the form parse.ts stores). Other 6-2-1-4 shapes (all-letter or digit-leading
 * office codes) are hyphenated the same way, the form the lookup also searches; anything else stays as given, upper case.
 */
export function canonicalPiid(s: string): string | null {
  const t = s.trim().toUpperCase();
  if (!t) return null;
  return contractNumbers(t)[0] ?? hyphenatedContractNumber(t) ?? t;
}

const ACTION: Record<string, AwardRow['action']> = { new: 'award', modification: 'modification', order: 'order' };

const COUNT_WORD = /^(?:the following|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|several|multiple|\d+)\b/i;
const GROUP_NOUN = /\b(?:companies|contractors|firms|teams|vendors|offerors|businesses|airlines|carriers|awardees)\b/i;

/** The archive's `company` (text before the first comma): one firm, a multiple-award lead-in, or not a name. */
export function contractorFromCsv(company: string): { contractors: Contractor[]; multiple: boolean } {
  const t = company.replace(/\s+/g, ' ').trim();
  if (!t) return { contractors: [], multiple: false };
  if (COUNT_WORD.test(t) || (GROUP_NOUN.test(t) && /\b(?:have|were|are|each)\b/i.test(t))) return { contractors: [], multiple: true };
  // A lead-in sentence ("... has been awarded ..."), not a name.
  if (t.length > 120 || /\b(?:has|have|was|were|is|are)\s+(?:been\s+)?(?:awarded|modified|selected)\b/i.test(t)) return { contractors: [], multiple: false };
  return { contractors: [{ name: t.replace(/\*+/g, '').trim(), small_business: /\*/.test(t), location: null }], multiple: false };
}

type ParsedParagraph = ReturnType<typeof parseParagraph>;

/**
 * parse.ts's contract numbers plus the shapes it skips (from the paragraph text, then the CSV's `all_piids`), all in the
 * hyphenated form the lookup searches. Merged, never only used when the parsed list is empty. A paragraph parse.ts could
 * not read at all (`unparsed`) gets no numbers from its text, as before; the CSV's still apply. When parse.ts found no
 * primary, it is the last skipped-shape number in the closing parentheses (parse.ts's own rule), then the CSV's `piid`;
 * never a solicitation number, and unknown stays null. parse_status is recomputed from the merged fields.
 */
export function withAllContractNumbers(p: ParsedParagraph, extra: { primary?: string | null; amount?: number | null; numbers?: string[] } = {}): ParsedParagraph {
  const squash = (x: string) => x.replace(/-/g, '');
  const contract_numbers = [...p.contract_numbers];
  const seen = new Set(contract_numbers.map(squash));
  const readable = p.parse_status !== 'unparsed';
  for (const n of [...(readable ? otherContractNumbers(p.raw_text) : []), ...(extra.numbers ?? [])]) {
    if (seen.has(squash(n))) continue;
    seen.add(squash(n));
    contract_numbers.push(n);
  }
  const closing = readable ? p.raw_text.replace(/\s+/g, ' ').trim().match(/\(([^()]*)\)\s*\.?\s*$/) : null;
  const closingPrimary = closing ? otherContractNumbers(closing[1]).filter((n) => !isSolicitationNumber(n)).at(-1) ?? null : null;
  const primary_contract_number = p.primary_contract_number ?? closingPrimary ?? extra.primary ?? null;
  const amount_usd = p.amount_usd ?? extra.amount ?? null;
  const have = [p.contractors.length > 0, amount_usd != null, contract_numbers.length > 0];
  const parse_status = p.parse_status === 'unparsed' && !have.some(Boolean) ? 'unparsed' : have.every(Boolean) ? 'parsed' : 'partial';
  return { ...p, contract_numbers, primary_contract_number, amount_usd, parse_status };
}

function awardFrom(row: ArchiveCsvRow, announcementId: string, raw: string | undefined): AwardRow {
  const ordinal = Number(row.para);
  const component = row.service.trim() || null;
  const csvNumbers = [...new Set(row.all_piids.split(/\s+/).map(canonicalPiid).filter((x): x is string => !!x))];
  // A solicitation number (B/Q/R/T) is not an award: never the primary, same rule as parse.ts. Unknown stays null.
  const csvPiid = canonicalPiid(row.piid);
  const csvPrimary = csvPiid && !isSolicitationNumber(csvPiid) && !isSolicitationNumber(row.piid) ? csvPiid : null;
  const csvAmount = row.amount.trim() === '' ? null : Number(row.amount);
  const amount = csvAmount != null && Number.isFinite(csvAmount) ? csvAmount : null;
  const common = { id: archiveAwardId(announcementId, ordinal), announcement_id: announcementId, announcement_date: row.date };
  if (raw && raw.trim()) {
    const merged = withAllContractNumbers(parseParagraph(raw, component, ordinal), { primary: csvPrimary, amount, numbers: csvNumbers });
    return { ...merged, ...common, parser_version: ARCHIVE_RAW_VERSION };
  }
  const { contractors, multiple } = contractorFromCsv(row.company);
  const have = [contractors.length > 0, amount != null, csvNumbers.length > 0];
  return {
    ...common,
    component, ordinal, raw_text: row.company.trim() || '(text not archived)',
    parse_status: have.every(Boolean) ? 'parsed' : 'partial',
    contractors, multiple_award: multiple, amount_usd: amount, action: ACTION[row.kind.trim()] ?? null,
    contract_numbers: csvNumbers, primary_contract_number: csvPrimary,
    modification_number: null, work_locations: null, completion_date: null, contracting_activity: null,
    competed: null, offers_received: null, obligated_at_award_usd: null,
    parser_version: ARCHIVE_CSV_VERSION,
  };
}

/** The synthetic announcement for one archived page; sorts `awards` by ordinal in place. */
function announcementRow(date: string, articleId: string, awards: AwardRow[], page: string[] | null): AnnouncementRow {
  awards.sort((a, b) => a.ordinal - b.ordinal);
  const counts = { parsed: 0, partial: 0, unparsed: 0 };
  for (const a of awards) counts[a.parse_status]++;
  return {
    id: archiveAnnouncementId(date, articleId), message_id: archiveMessageId(date, articleId), provider_email_id: `war-gov-archive:${articleId}`,
    from_address: 'archive@war.gov', subject: `Contracts for ${date}`, received_at: `${date}T00:00:00.000Z`, status: 'accepted',
    quarantine_reason: null, announcement_date: date,
    body_text: page ? page.join('\n\n') : awards.map((a) => a.raw_text).join('\n\n'),
    parser_version: page ? ARCHIVE_RAW_VERSION : ARCHIVE_CSV_VERSION,
    paragraphs_total: awards.length, paragraphs_parsed: counts.parsed, paragraphs_partial: counts.partial, paragraphs_unparsed: counts.unparsed,
  };
}

export interface ArchivedPage { date: string; article_id: string; paragraphs: string[] }

/** A section heading on an archived page ("NAVY", "DEFENSE LOGISTICS AGENCY"): the rule awards.csv.gz was built with. */
export const isArchiveHeading = (p: string) => p.length <= 80 && /[A-Z]/.test(p) && p === p.toUpperCase() && !/\$|\d{4}/.test(p);
/** An award paragraph names a dollar amount; the masthead's "valued at $7.5 million or more" line is not one. */
const THRESHOLD_LINE = /\bvalued at \$\s?[\d.,]+(?:\s(?:million|billion))?\s+or more\b/i;
export const isArchiveAward = (p: string) => /\$\s?\d/.test(p) && !THRESHOLD_LINE.test(p);

/**
 * The archive sometimes splits one paragraph in two at a line break ("... firm-fixed-price, one-" / "year contract ...",
 * "... This task order" / "provides ..."). A paragraph that starts in lower case after one that does not end a sentence
 * (or ends in a hyphen) is joined to it. The joined text stays at the first part's index (so ids do not move) and the
 * continuation's slot becomes null.
 */
export function joinContinuations(paragraphs: unknown[]): Array<string | null> {
  const out: Array<string | null> = paragraphs.map((p) => (typeof p === 'string' ? p : null));
  let open = -1; // index of the paragraph a continuation would join
  for (let i = 0; i < out.length; i++) {
    const p = out[i];
    if (p === null) continue;
    const prev = open >= 0 ? out[open] : null;
    if (prev !== null && !isArchiveHeading(prev) && /^[a-z]/.test(p.trimStart()) && (/-$/.test(prev.trimEnd()) || !/[.!?)"\u201d]$/.test(prev.trimEnd()))) {
      out[open] = /-$/.test(prev.trimEnd()) ? prev.trimEnd() + p.trimStart() : `${prev.trimEnd()} ${p.trimStart()}`;
      out[i] = null;
      continue;
    }
    open = i;
  }
  return out;
}

/**
 * PRIMARY: archived pages -> announcements + awards, each award paragraph parsed by parse.ts under the heading above it.
 * ordinal = the paragraph's index on the page. A page seen twice (same date and article) keeps the last copy.
 */
export function mapRawPages(pages: Iterable<ArchivedPage>, opts: { since?: string } = {}): ArchiveMapped & { duplicate_pages: number } {
  const skipped: ArchiveMapped['skipped'] = [];
  const byKey = new Map<string, ArchivedPage>();
  let duplicate_pages = 0;
  let n = 0;
  for (const pg of pages) {
    n++;
    const date = String(pg.date ?? '');
    const articleId = String(pg.article_id ?? '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { skipped.push({ line: n, reason: 'bad date' }); continue; }
    if (!/^\d+$/.test(articleId)) { skipped.push({ line: n, reason: 'bad article_id' }); continue; }
    if (!Array.isArray(pg.paragraphs)) { skipped.push({ line: n, reason: 'no paragraphs' }); continue; }
    if (opts.since && date < opts.since) continue;
    const key = `${date}|${articleId}`;
    if (byKey.has(key)) duplicate_pages++;
    byKey.set(key, { date, article_id: articleId, paragraphs: pg.paragraphs });
  }
  const announcements: AnnouncementRow[] = [];
  const awardsByAnnouncement = new Map<string, AwardRow[]>();
  for (const pg of byKey.values()) {
    const id = archiveAnnouncementId(pg.date, pg.article_id);
    let heading: string | null = null;
    const awards: AwardRow[] = [];
    joinContinuations(pg.paragraphs).forEach((p, ordinal) => {
      if (p === null) return;
      if (isArchiveHeading(p)) { heading = p.replace(/\s+/g, ' ').trim(); return; }
      if (!isArchiveAward(p)) return;
      awards.push({
        ...withAllContractNumbers(parseParagraph(p, heading, ordinal)),
        id: archiveAwardId(id, ordinal), announcement_id: id, announcement_date: pg.date, parser_version: ARCHIVE_RAW_VERSION,
      });
    });
    if (!awards.length) continue;
    announcements.push(announcementRow(pg.date, pg.article_id, awards, pg.paragraphs));
    awardsByAnnouncement.set(id, awards);
  }
  announcements.sort((a, b) => String(a.announcement_date).localeCompare(String(b.announcement_date)) || a.id.localeCompare(b.id));
  return { announcements, awardsByAnnouncement, skipped, duplicate_pages };
}

/** FALLBACK (no archived text): awards.csv.gz rows -> announcements + awards. A row without a valid date, article id or paragraph index is skipped and reported. */
export function mapArchive(rows: ArchiveCsvRow[], raw: RawPages | null = null, opts: { since?: string } = {}): ArchiveMapped {
  const skipped: ArchiveMapped['skipped'] = [];
  const groups = new Map<string, { date: string; article_id: string; rows: ArchiveCsvRow[] }>();
  rows.forEach((r, n) => {
    const line = n + 2; // header is line 1
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date ?? '')) return void skipped.push({ line, reason: 'bad date' });
    if (!/^\d+$/.test(String(r.article_id ?? '').trim())) return void skipped.push({ line, reason: 'bad article_id' });
    if (!/^\d+$/.test(String(r.para ?? '').trim())) return void skipped.push({ line, reason: 'bad para' });
    if (opts.since && r.date < opts.since) return;
    const key = `${r.date}|${r.article_id.trim()}`;
    const g = groups.get(key) ?? { date: r.date, article_id: r.article_id.trim(), rows: [] };
    g.rows.push(r);
    groups.set(key, g);
  });

  const announcements: AnnouncementRow[] = [];
  const awardsByAnnouncement = new Map<string, AwardRow[]>();
  for (const [key, g] of groups) {
    const id = archiveAnnouncementId(g.date, g.article_id);
    const page = raw?.get(key) ?? null;
    const seen = new Set<number>();
    const awards: AwardRow[] = [];
    for (const r of g.rows) {
      const ord = Number(r.para);
      if (seen.has(ord)) { skipped.push({ line: -1, reason: `duplicate paragraph ${key}#${ord}` }); continue; }
      seen.add(ord);
      awards.push(awardFrom(r, id, page?.[ord]));
    }
    announcements.push(announcementRow(g.date, g.article_id, awards, page));
    awardsByAnnouncement.set(id, awards);
  }
  announcements.sort((a, b) => String(a.announcement_date).localeCompare(String(b.announcement_date)) || a.id.localeCompare(b.id));
  return { announcements, awardsByAnnouncement, skipped };
}
