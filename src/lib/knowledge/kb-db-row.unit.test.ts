/**
 * The register's rows survive the DATABASE round trip with everything the ranker needs (Agent 4, 2026-11-29).
 * Live verify-rules-kb passed 2 of 5 acceptance lookups because kb_rule_claims had no keywords column: tests that
 * ranked locally built rows passed while the live table ranked on text alone. Here the rows go through exactly the
 * columns the migrations create (toDbRow → table columns only → fromDbRow) before the lookups run.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildRegisterRows, buildVerificationRows, parseRulesKb, rankRuleClaims, toDbRow, fromDbRow, KB_DB_COLUMNS, RULES_KB_DOC,
  type SourcesSnapshot, type VerificationFile, type RegisterRow,
} from './rules-kb';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const MIG = 'supabase/migrations';

/** Columns kb_rule_claims has after every migration that touches it (CREATE TABLE + ADD COLUMN). */
function tableColumns(): Set<string> {
  const cols = new Set<string>();
  for (const f of readdirSync(join(process.cwd(), MIG)).filter((n) => n.endsWith('.sql')).sort()) {
    const sql = read(`${MIG}/${f}`);
    const create = sql.match(/CREATE TABLE IF NOT EXISTS (?:public\.)?kb_rule_claims \(([\s\S]*?)\n\);/);
    if (create) {
      for (const line of create[1].split('\n')) {
        const m = line.match(/^\s{2}([a-z_]+)\s+(text|int|jsonb|date|boolean|timestamptz|tsvector)\b/);
        if (m) cols.add(m[1]);
      }
    }
    for (const m of sql.matchAll(/ALTER TABLE (?:public\.)?kb_rule_claims ADD COLUMN IF NOT EXISTS ([a-z_]+)/g)) cols.add(m[1]);
  }
  return cols;
}

const built = (): RegisterRow[] => [
  ...buildRegisterRows(parseRulesKb(read(RULES_KB_DOC)), JSON.parse(read('docs/knowledge/how-government-buys-now-2026-11-27.sources.json')) as SourcesSnapshot),
  ...buildVerificationRows(JSON.parse(read('docs/knowledge/consortia-status-2026-11-27.json')) as VerificationFile),
];
/** What a SELECT * returns: only the table's columns, JSON-serialized like PostgREST. */
const throughTable = (rows: RegisterRow[], cols: Set<string>) => rows.map((r) => {
  const db = JSON.parse(JSON.stringify(toDbRow(r, '2026-11-29T00:00:00Z'))) as Record<string, unknown>;
  return fromDbRow(Object.fromEntries(Object.entries(db).filter(([k]) => cols.has(k))));
});

// The same five acceptance lookups as scripts/kb/verify-rules-kb.ts.
const ACCEPTANCE: Array<[string, string]> = [
  ['order of precedence set-aside', 'KB-1'],
  ['simplified acquisition threshold', 'KB-6'],
  ['SDVOSB sole source limit', 'KB-6'],
  ['Portfolio Acquisition Executive', 'KB-11'],
  ['VA Rule of Two Kingdomware', 'KB-4'],
];
const top = (rows: RegisterRow[]) => ACCEPTANCE.map(([q]) => rankRuleClaims(q, rows, 1)[0]?.claim_id ?? null);

describe('kb_rule_claims row shape', () => {
  it('KB_DB_COLUMNS is exactly the table columns the migrations create (minus generated/managed ones)', () => {
    const cols = tableColumns();
    expect(cols.has('keywords')).toBe(true);
    const written = new Set<string>(KB_DB_COLUMNS);
    expect([...written].filter((c) => !cols.has(c))).toEqual([]); // never write a column the table lacks
    expect([...cols].filter((c) => !written.has(c) && c !== 'search_tsv' && c !== 'created_at')).toEqual([]); // never drop one it has
    expect(verifyScript()).toEqual(ACCEPTANCE);
  });
  it('after the database round trip, all 5 acceptance lookups hit their entry', () => {
    const rows = throughTable(built(), tableColumns());
    expect(rows).toHaveLength(40);
    expect(rows.find((r) => r.claim_id === 'KB-6')!.keywords.length).toBeGreaterThan(0);
    expect(top(rows)).toEqual(ACCEPTANCE.map(([, want]) => want));
  });
  it('control: a table without the keywords column ranks on text alone and fails (the live 2-of-5)', () => {
    const cols = tableColumns();
    cols.delete('keywords');
    expect(top(throughTable(built(), cols))).toEqual(['KB-3', 'KB-2', 'KB-4', 'KB-11', 'KB-4']);
  });
  it('fromDbRow keeps dates as YYYY-MM-DD and defaults missing arrays', () => {
    const r = fromDbRow({ claim_id: 'KB-1', entry_no: 1, part: 'A', claim: 'x', legal_status: 'statute', verified: true, verified_on: '2026-11-27', recheck_interval_days: 365, status: 'current', search_text: 'x', effective_date: '2025-10-01T00:00:00Z' });
    expect(r).toMatchObject({ keywords: [], caveats: [], sources: [], effective_date: '2025-10-01', verified_on: '2026-11-27' });
  });
});

/** The acceptance list in the live verify script, so the two never drift. */
function verifyScript(): Array<[string, string]> {
  const src = read('scripts/kb/verify-rules-kb.ts');
  return [...src.matchAll(/\['([^']+)', '(KB-\d+)'\]/g)].map((m) => [m[1], m[2]]);
}
