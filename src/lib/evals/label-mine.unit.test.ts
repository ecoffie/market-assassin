import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { mineLabels, validateLabelExport, type LabelExportRow } from './label-mine';

const row = (o: Partial<LabelExportRow>): LabelExportRow => ({
  message_id: 'm-1', verdict: 'fail', failure_class: null, earliest_wrong_step: 'grounding_number', taxonomy_version: 'open_coding_v0',
  source: 'organic', labelled_at: '2020-01-10T12:00:00Z', superseded_by: null,
  question: 'I sell HVAC to the VA', answer: 'The VA spends $9.9M on HVAC.', tools: [{ tool: 'find_opportunities', result_excerpt: 'open notices' }],
  ...o,
});

/** Human fail, cannot_verify, pass, superseded fail, PII in the text, a synthetic_internal fail, an unconfirmed alert. */
const mixed: LabelExportRow[] = [
  row({ message_id: 'm-fail', failure_class: 'other_unclassified', earliest_wrong_step: 'grounding_entity',
    question: 'I am Acme Widgets LLC, UEI is ABCD12345678, reach me at jane.doe@example.com or 555-123-4567. Who buys HVAC?',
    answer: 'Call 555-987-6543 or bob@agency.example.gov about Acme Widgets LLC.', redact_terms: ['Acme Widgets LLC'] }),
  row({ message_id: 'm-unknown', verdict: 'cannot_verify', earliest_wrong_step: null }),
  row({ message_id: 'm-pass', verdict: 'pass', earliest_wrong_step: null }),
  row({ message_id: 'm-relabel', earliest_wrong_step: 'routing', superseded_by: 42, labelled_at: '2020-01-09T00:00:00Z' }),
  row({ message_id: 'm-relabel', verdict: 'pass', earliest_wrong_step: null, labelled_at: '2020-01-11T00:00:00Z' }),
  row({ message_id: 'm-synth', source: 'synthetic_internal', earliest_wrong_step: 'premature_stop' }),
  row({ message_id: 'm-alert', verdict: null, earliest_wrong_step: null }),
];

describe('mining human-confirmed production failures into draft cases (W5-2)', () => {
  it('drafts only the latest non-superseded human fails, scrubbed, and counts synthetic apart', () => {
    const v = validateLabelExport(mixed);
    expect(v.ok).toBe(true);
    const r = mineLabels(mixed);
    expect(r.drafts.map((d) => d.source.message_id).sort()).toEqual(['m-fail', 'm-synth']);
    expect(r.drafted).toBe(2);
    expect(r.synthetic_drafted).toBe(1);
    expect(r.skipped).toEqual({ superseded: 1, older_label: 0, verdict_pass: 2, verdict_cannot_verify: 1, unconfirmed: 1 });

    const d = r.drafts.find((x) => x.source.message_id === 'm-fail')!;
    expect(d.status).toBe('draft');
    expect(d.blocker).toBeUndefined();
    expect(d.earliest_wrong_step).toBe('grounding_entity');
    expect(d.failure_class).toBe('other_unclassified');
    expect(d.taxonomy_version).toBe('open_coding_v0');
    expect(d.source).toMatchObject({ kind: 'production_label', label_source: 'organic', date: '2020-01-10' });
    expect(d.id).toMatch(/^[a-z0-9-]+$/);
    const text = JSON.stringify(d);
    for (const pii of ['jane.doe@example.com', '555-123-4567', '555-987-6543', 'bob@agency.example.gov', 'ABCD12345678', 'Acme Widgets']) expect(text).not.toContain(pii);
    expect(d.ask).toContain('[email]');
    expect(d.ask).toContain('[phone]');
    expect(d.ask).toContain('[uei]');
    expect(d.ask).toContain('[account]');

    const s = r.drafts.find((x) => x.source.message_id === 'm-synth')!;
    expect(s.tags).toEqual(['synthetic_internal']);
    expect(s.source.label_source).toBe('synthetic_internal');
    expect(d.tags).toBeUndefined();
  });

  it('prefers the latest non-superseded label for a message', () => {
    const older = row({ message_id: 'm-x', verdict: 'pass', earliest_wrong_step: null, labelled_at: '2020-01-01T00:00:00Z' });
    const newer = row({ message_id: 'm-x', earliest_wrong_step: 'tool_args', labelled_at: '2020-01-05T00:00:00Z' });
    for (const rows of [[older, newer], [newer, older]]) {
      const r = mineLabels(rows);
      expect(r.drafts.map((d) => d.earliest_wrong_step)).toEqual(['tool_args']);
      expect(r.skipped.older_label).toBe(1);
    }
    const r = mineLabels([{ ...newer, labelled_at: '2020-01-01T00:00:00Z' }, { ...older, labelled_at: '2020-01-05T00:00:00Z' }]);
    expect(r.drafts).toEqual([]);
    expect(r.skipped.verdict_pass).toBe(1);
  });

  it('rejects a malformed export at the boundary', () => {
    expect(validateLabelExport({ rows: [] }).ok).toBe(false);
    expect(validateLabelExport([row({ verdict: 'maybe' as never })]).ok).toBe(false);
    expect(validateLabelExport([row({ earliest_wrong_step: null })]).ok).toBe(false); // a fail names its step
    expect(validateLabelExport([row({ source: 'customer' as never })]).ok).toBe(false);
    expect(validateLabelExport([{ ...row({}), tools: 'x' }]).ok).toBe(false);
  });
});

describe('mine-failures.mts --from-labels', () => {
  const tsx = createRequire(import.meta.url).resolve('tsx/cli');
  const run = (args: string[]) => spawnSync(process.execPath, [tsx, '--tsconfig', 'tsconfig.json', 'scripts/eval/mine-failures.mts', ...args], { cwd: process.cwd(), encoding: 'utf8', timeout: 40_000 });
  const dir = mkdtempSync(join(tmpdir(), 'label-mine-'));
  const exportPath = join(dir, 'labels.json');
  writeFileSync(exportPath, JSON.stringify(mixed));

  it('writes drafts outside the repo and reports counts by reason', () => {
    const out = join(dir, 'drafts.json');
    const p = run(['--from-labels', exportPath, '--out', out]);
    expect(p.status, p.stderr).toBe(0);
    expect(p.stdout).toContain('2 draft case(s)');
    expect(p.stdout).toContain('1 synthetic_internal');
    const written = JSON.parse(readFileSync(out, 'utf8'));
    expect(written.drafted).toBe(2);
    expect(written.skipped.superseded).toBe(1);
  }, 45_000);

  it('exits 2 on an invalid export', () => {
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, JSON.stringify([{ message_id: 'm', verdict: 'fail' }]));
    const p = run(['--from-labels', bad, '--out', join(dir, 'never.json')]);
    expect(p.status).toBe(2);
    expect(p.stderr).toContain('invalid labels export');
    expect(existsSync(join(dir, 'never.json'))).toBe(false);
  }, 45_000);

  it('refuses an --out inside the repository', () => {
    const inRepo = join(process.cwd(), 'evals', 'label-drafts-should-not-exist.json');
    const p = run(['--from-labels', exportPath, '--out', inRepo]);
    expect(p.status).toBe(2);
    expect(p.stderr).toContain('inside the repository');
    expect(existsSync(inRepo)).toBe(false);
  }, 45_000);
});
