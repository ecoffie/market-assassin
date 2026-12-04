/**
 * MRR-03: static reference titles for NAICS 2022 and PSC codes (2026-11-30).
 *
 * §5 printed a PSC/NAICS title only when keyword coverage happened to return that code, so a supplied code outside
 * the coverage set read "Unknown" even though its official title is public. These tables are the official sources:
 *   NAICS 2022  U.S. Census Bureau, 6-digit industries (+ 2-digit sector titles)   data/naics-2022-titles.json
 *   PSC         GSA PSC Manual, April 2025, active codes only                       data/psc-titles.json
 * Each file records its source URL, retrieval date and the source file's SHA-256.
 *
 * A code that is NOT in a table has no title: the caller keeps it Unknown. A title is never generated or guessed.
 */
import naicsData from './data/naics-2022-titles.json';
import pscData from './data/psc-titles.json';

const NAICS = naicsData as { _source: Record<string, string>; sectors: Record<string, string>; codes: Record<string, string> };
const PSC = pscData as { _source: Record<string, string>; codes: Record<string, { title: string; group?: string }> };

export const NAICS_TITLE_SOURCE = `${NAICS._source.publisher}, ${NAICS._source.title} (${NAICS._source.url}, retrieved ${NAICS._source.retrieved})`;
export const PSC_TITLE_SOURCE = `${PSC._source.publisher}, ${PSC._source.title} (${PSC._source.url}, retrieved ${PSC._source.retrieved})`;

export interface NaicsReference { code: string; title: string; sector: string | null }
export interface PscReference { code: string; title: string; officialTitle: string; category: 'service' | 'product'; group: string | null }

/** The official 2022 title for a 6-digit NAICS code and its 2-digit sector title, or null when the code is not in the table. */
export function naicsReference(code: string | null | undefined): NaicsReference | null {
  const c = String(code ?? '').trim();
  const title = NAICS.codes[c];
  if (!title) return null;
  const two = c.slice(0, 2);
  const sectorKey = Object.keys(NAICS.sectors).find((k) => {
    const [a, b] = k.split('-');
    return b ? two >= a && two <= b : k === two;
  });
  return { code: c, title, sector: sectorKey ? NAICS.sectors[sectorKey] : null };
}

/**
 * PSC names are published in capitals with a "SUPPORT- " style dash ("SUPPORT- PROFESSIONAL: ENGINEERING/TECHNICAL").
 * Shown as a reader writes it: "Support Professional: Engineering/Technical". Only case and that dash change; no word
 * is added or removed.
 */
export function pscDisplayTitle(official: string): string {
  const SMALL = new Set(['and', 'or', 'of', 'the', 'for', 'in', 'on', 'to', 'a', 'an', 'with', 'by', 'at']);
  // Acronyms the PSC Manual uses, kept upper-case (a small fixed list; anything else is title-cased).
  const ACRONYMS = new Set(['it', 'r&d', 'a&e', 'adp', 'hvac', 'us', 'dod', 'nasa', 'atm', 'av']);
  const cap = (w: string, first: boolean) => {
    const core = w.replace(/^[^a-z0-9&]+|[^a-z0-9&]+$/g, '');
    if (ACRONYMS.has(core)) return w.replace(core, core.toUpperCase());
    if (!first && SMALL.has(w)) return w;
    // Capitalise the first LETTER, after any leading punctuation such as "(".
    return w.replace(/^([^a-z0-9]*)([a-z])/, (_m, p: string, c: string) => p + c.toUpperCase());
  };
  return official
    .replace(/-\s+/g, ' ')
    .toLowerCase()
    .split(/\s+/)
    .map((word, i) => word.split('/').map((part, j) => cap(part, i === 0 && j === 0)).join('/'))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The official PSC name (verbatim and for display), its service/product category and parent group, or null. */
export function pscReference(code: string | null | undefined): PscReference | null {
  const c = String(code ?? '').trim().toUpperCase();
  const row = PSC.codes[c];
  if (!row) return null;
  return {
    code: c,
    officialTitle: row.title,
    title: pscDisplayTitle(row.title),
    // Service PSCs start with a letter, product PSCs with a digit (PSC Manual).
    category: /^[A-Z]/.test(c) ? 'service' : 'product',
    group: row.group ?? null,
  };
}
