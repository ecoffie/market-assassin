import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { datasetBanner, perCaseOutputRefusal, readDatasetMeta, runTripwire, type DatasetMeta } from './dataset-status';

const meta = (status: DatasetMeta['status']): DatasetMeta => ({
  status, status_reason: 'why', rubric_version: null,
  labelled_by: { type: 'agent', model: null, session_or_pr: null, blind_to_rules: true },
});

describe('dataset status (Data Core harness rule 2)', () => {
  it('red check: per-case flags are refused on a blind set', () => {
    for (const f of ['--detail', '--missed', '--alarms', '--rule']) expect(perCaseOutputRefusal(meta('blind'), 'x.json', ['--sets', 'a', f])).toMatch(/BLIND set/);
    expect(perCaseOutputRefusal(meta('blind'), 'x.json', ['--sets', 'a'])).toBeNull();
  });
  it('red check: --write-results, --piid and --replay-out are per-case output too, in both flag forms', () => {
    for (const f of ['--write-results', '--piid', '--replay-out', '--rule']) {
      expect(perCaseOutputRefusal(meta('blind'), 'x.json', [f, 'v'])).toMatch(new RegExp(`BLIND set: ${f}`));
      expect(perCaseOutputRefusal(meta('blind'), 'x.json', [`${f}=v`])).toMatch(new RegExp(`BLIND set: ${f}`));
    }
    expect(perCaseOutputRefusal(meta('blind'), 'x.json', ['--rules-version=1', '--details'])).toBeNull();
  });
  it('seen and dev sets allow per-case output but print a DEV ONLY banner', () => {
    expect(perCaseOutputRefusal(meta('seen'), 'x.json', ['--missed'])).toBeNull();
    expect(datasetBanner(meta('seen'), 'x.json')).toMatch(/^DEV ONLY — x\.json is SEEN/);
    expect(datasetBanner(meta('dev'), 'x.json')).toMatch(/is DEV/);
    expect(datasetBanner(meta('blind'), 'x.json')).toBeNull();
  });
  it('a file without a valid dataset block is refused, naming the gap', () => {
    expect(() => readDatasetMeta({ cases: [] }, 'a.json')).toThrow(/no "dataset" block/);
    expect(() => readDatasetMeta({ dataset: { ...meta('blind'), status: 'unseen' } }, 'a.json')).toThrow(/blind, seen or dev/);
    expect(() => readDatasetMeta({ dataset: { ...meta('blind'), status_reason: '' } }, 'a.json')).toThrow(/status_reason/);
    expect(() => readDatasetMeta({ dataset: { ...meta('blind'), labelled_by: { type: 'robot' } } }, 'a.json')).toThrow(/labelled_by.type/);
    const { model: _m, ...noModel } = meta('blind').labelled_by;
    expect(() => readDatasetMeta({ dataset: { ...meta('blind'), labelled_by: noModel } }, 'a.json')).toThrow(/labelled_by.model/);
  });
});

describe('run tripwire (Data Core harness rule 7)', () => {
  it('red check: zero scored cases is a set-up failure', () => {
    expect(runTripwire({ total: 0, undecided: 0, allowHighUnknown: true })).toMatch(/no cases/);
  });
  it('red check: more than half undecidable fails unless allowed', () => {
    expect(runTripwire({ total: 40, undecided: 40, allowHighUnknown: false })).toMatch(/over 50%/);
    expect(runTripwire({ total: 40, undecided: 21, allowHighUnknown: false })).toMatch(/over 50%/);
    expect(runTripwire({ total: 40, undecided: 20, allowHighUnknown: false })).toBeNull();
    expect(runTripwire({ total: 40, undecided: 40, allowHighUnknown: true })).toBeNull();
  });
});

describe('every Data Core label file carries a valid dataset block', () => {
  const root = join(process.cwd(), 'scripts');
  const files = ['record-errors-eval', 'incumbent-eval'].flatMap((d) =>
    readdirSync(join(root, d)).filter((f) => /labels.*\.json$/.test(f)).map((f) => join(d, f)));
  it('finds the label files', () => { expect(files.length).toBeGreaterThanOrEqual(10); });
  it.each(files)('%s', (f) => {
    const m = readDatasetMeta(JSON.parse(readFileSync(join(root, f), 'utf8')), f);
    expect(['blind', 'seen', 'dev']).toContain(m.status);
  });
});
