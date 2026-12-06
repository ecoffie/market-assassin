/**
 * Privacy guard for the extraction gold set (Reviewer B / Release Bay on #2992). The repo is public, so the case list
 * and gold files may never reveal which solicitations our customers are pursuing:
 *   1. no extraction-eval code reads a customer table (pursuit documents, pipelines, saved searches, per-user rows);
 *   2. the working case list is git-ignored;
 *   3. every committed gold file records a PUBLIC selection rule (validateGold enforces it too).
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { selectionErrors, validateGold, PUBLIC_SAMPLE_SOURCE, COMMITTED_BENCHMARK_SOURCE, type GoldFile } from './gold';

const ROOT = process.cwd();
const SCRIPTS = join(ROOT, 'scripts/extraction-eval');
const LIB = join(ROOT, 'src/lib/evals/extraction');
/** Tables and columns that carry customer activity. */
const CUSTOMER = /\b(pursuit_documents|user_pipeline|pipeline_id|user_email|owner_email|saved_searches|user_notification_settings|user_engagement|vault_documents)\b/;
const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

describe('extraction eval selection is public-only', () => {
  const files = [
    ...readdirSync(SCRIPTS).filter((f) => f.endsWith('.mts')).map((f) => join(SCRIPTS, f)),
    ...readdirSync(LIB).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts')).map((f) => join(LIB, f)),
  ];
  it('no extraction-eval code reads a customer table', () => {
    expect(files.length).toBeGreaterThan(5);
    const hits = files.filter((f) => CUSTOMER.test(strip(readFileSync(f, 'utf8')))).map((f) => f.replace(`${ROOT}/`, ''));
    expect(hits).toEqual([]);
  });
  it('the picker reads the public SAM notice cache', () => {
    expect(strip(readFileSync(join(SCRIPTS, 'pick-cases.mts'), 'utf8'))).toMatch(/from\('sam_opportunities'\)/);
  });
  it('the working case list (cases.json) is git-ignored', () => {
    expect(readFileSync(join(SCRIPTS, '.gitignore'), 'utf8').split('\n').map((l) => l.trim())).toContain('cases.json');
  });
  it('every committed gold file records a public selection rule', () => {
    const dir = join(SCRIPTS, 'gold');
    const golds = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')) : [];
    for (const f of golds) expect(selectionErrors(JSON.parse(readFileSync(join(dir, f), 'utf8')) as GoldFile), f).toEqual([]);
  });
});

describe('selectionErrors / validateGold provenance', () => {
  const snap = { notice_id: 'N1', solicitation_number: null, title: 't', notice_type: null, fetched_at: '2025-01-01', documents: [{ document_id: 'd1', filename: 'a.pdf', text: 'The contractor shall provide all labor and materials for the work.', doc_kind: null, role: 'attachment' as const }] };
  const base = (selection: unknown): GoldFile => ({
    notice_id: 'N1', solicitation_number: null, label: 't', notice_type: null, built: '2025-01-01', method: 'm',
    selection: selection as GoldFile['selection'], reviewed_by: null, reviewed_at: null,
    documents: [{ document_id: 'd1', filename: 'a.pdf', sha256: '', chars: 0 }], anchors: [],
  });
  it('accepts the public sample and the committed benchmark', () => {
    expect(selectionErrors(base({ source: PUBLIC_SAMPLE_SOURCE, rule: 'r', seed: 's' }))).toEqual([]);
    expect(selectionErrors(base({ source: COMMITTED_BENCHMARK_SOURCE, rule: 'r' }))).toEqual([]);
  });
  it('rejects missing provenance, a customer-derived source, and an empty rule', () => {
    expect(selectionErrors(base(undefined))[0]).toMatch(/no selection provenance/);
    expect(selectionErrors(base({ source: 'pursuit_documents', rule: 'saved by customers' }))[0]).toMatch(/not a public selection rule/);
    expect(selectionErrors(base({ source: 'unknown', rule: '' }))[0]).toMatch(/not a public selection rule/);
    expect(selectionErrors(base({ source: PUBLIC_SAMPLE_SOURCE, rule: ' ' }))[0]).toMatch(/rule is empty/);
  });
  it('validateGold fails a gold file without a public selection, so it can never be scored', () => {
    expect(validateGold(base({ source: 'pursuit_documents', rule: 'x' }), snap).errors.join('\n')).toMatch(/not a public selection rule/);
  });
});
