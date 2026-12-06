/**
 * Rebuild src/data/agency-pain-points-historical-gao-1993-2000.json after an APPROVED change to the
 * served pain-point JSON, with no database access.
 *
 *   npx tsx scripts/painpoints/rebuild-legacy-gao-archive.ts src/data/agency-pain-points.json \
 *     src/data/agency-pain-points-historical-gao-1993-2000.json [<out>]
 *
 * Reads two local files, writes <out> only when given. Prints the new summary and whether the items
 * are unchanged. Running it on the served file the archive was generated from reproduces it.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { extractLegacyGaoTagged, legacySetHash, matchLegacyToGovinfo, type GovinfoGaoRow } from '../../src/lib/strategic-intel/legacy-gao-painpoints';
const [servedPath, archivePath, outPath] = process.argv.slice(2);
const archive = JSON.parse(readFileSync(archivePath, 'utf8'));
const seen = new Set<string>(); const rows: GovinfoGaoRow[] = [];
for (const it of archive.items) for (const ag of it.source_row_agencies) {
  const key = ag + '|' + it.source.source_document; if (seen.has(key)) continue; seen.add(key);
  rows.push({ agency_name: ag, title: it.source.title, publication_date: it.source.publication_date, source_url: it.source.source_url, source_document: it.source.source_document } as GovinfoGaoRow);
}
const tagged = extractLegacyGaoTagged(JSON.parse(readFileSync(servedPath, 'utf8')));
const items = matchLegacyToGovinfo(tagged, rows);
const years: Record<string, number> = {};
for (const a of items) { const y = a.source?.publication_date?.slice(0, 4) ?? 'unmatched'; years[y] = (years[y] ?? 0) + 1; }
const dates = items.map((a) => a.source?.publication_date).filter((d): d is string => !!d).sort();
const summary = { ...archive.summary,
  tagged_count: tagged.length, unique_texts: new Set(tagged.map((t) => t.text)).size, agencies: new Set(tagged.map((t) => t.agency)).size,
  set_hash: legacySetHash(tagged), matched: items.filter((a) => a.match_method !== 'unmatched').length,
  exact_title: items.filter((a) => a.match_method === 'exact_title').length, title_prefix: items.filter((a) => a.match_method === 'title_prefix').length,
  ambiguous_multi_document: items.filter((a) => a.alternate_sources.length > 0).length,
  agency_not_in_source_rows: items.filter((a) => a.match_method !== 'unmatched' && !a.agency_matches_source_row).length,
  source_filed_under_multiple_agencies: items.filter((a) => a.source_row_agencies.length > 1).length,
  earliest_publication: dates[0] ?? null, latest_publication: dates[dates.length - 1] ?? null, by_year: years };
const sameItems = JSON.stringify(items) === JSON.stringify(archive.items);
console.log(JSON.stringify({ sameItemsAsInput: sameItems, ...summary }));
if (outPath) writeFileSync(outPath, JSON.stringify({ _about: archive._about, summary, items }, null, 1) + '\n');
