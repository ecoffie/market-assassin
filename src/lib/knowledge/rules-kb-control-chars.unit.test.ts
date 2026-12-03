/**
 * Postgres refuses \u0000 in text/jsonb ("unsupported Unicode escape sequence"). The 2026-11-29 ingest --go failed
 * atomically on 12 NULs in KB-10's govinfo passage. No built register row may carry a C0 control character other
 * than tab, newline and carriage return, in any string, nested jsonb included.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildRegisterRows, buildVerificationRows, parseRulesKb, stripControlChars, scrubStrings, RULES_KB_DOC, type SourcesSnapshot, type VerificationFile } from './rules-kb';

// eslint-disable-next-line no-control-regex
const BAD = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/;
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

function badStrings(v: unknown, path = '$', out: string[] = []): string[] {
  if (typeof v === 'string') { if (BAD.test(v)) out.push(path); }
  else if (Array.isArray(v)) v.forEach((x, i) => badStrings(x, `${path}[${i}]`, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) badStrings(x, `${path}.${k}`, out);
  return out;
}

const buildAll = (snapshot: SourcesSnapshot) => [
  ...buildRegisterRows(parseRulesKb(read(RULES_KB_DOC)), snapshot),
  ...buildVerificationRows(JSON.parse(read('docs/knowledge/consortia-status-2026-11-27.json')) as VerificationFile),
];
const SNAPSHOT = () => JSON.parse(read('docs/knowledge/how-government-buys-now-2026-11-27.sources.json')) as SourcesSnapshot;

describe('register rows carry no control characters (what the ingest writes)', () => {
  it('every string in all 40 built rows is clean, nested jsonb included', () => {
    const rows = buildAll(SNAPSHOT());
    expect(rows).toHaveLength(40);
    expect(badStrings(rows)).toEqual([]);
  });
  it('the committed snapshot itself is clean', () => {
    expect(badStrings(SNAPSHOT())).toEqual([]);
  });
  it('a NUL in a fetched passage is stripped before search_text is built (the KB-10 case)', () => {
    const snap = SNAPSHOT();
    const [id, urls] = Object.entries(snap.passages).find(([, u]) => Object.values(u).some((p) => p.passage))!;
    const url = Object.keys(urls).find((u) => urls[u].passage)!;
    urls[url] = { ...urls[url], passage: `Presidential Documents \u0000 \u0000\u0000Federal Register\u0007` };
    const row = buildAll(snap).find((r) => r.claim_id === id)!;
    expect(row.sources.find((s) => s.url === url)!.passage).toBe('Presidential Documents  Federal Register');
    expect(BAD.test(row.search_text)).toBe(false);
  });
  it('helpers keep tab, newline and carriage return, and scrub nested values', () => {
    expect(stripControlChars('a\u0000b\tc\nd\re\u001F')).toBe('ab\tc\nd\re');
    expect(scrubStrings({ a: ['x\u0000'], b: { c: 'y\u0001' }, n: 1, z: null })).toEqual({ a: ['x'], b: { c: 'y' }, n: 1, z: null });
  });
  it('the fetch step strips them too, so a re-fetch cannot reintroduce them', () => {
    expect(read('scripts/kb/fetch-rule-sources.ts')).toMatch(/passage: stripControlChars\(cut\.join/);
  });
});
