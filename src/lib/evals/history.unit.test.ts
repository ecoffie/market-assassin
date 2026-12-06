import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendHistory, historyEntry, historyPath, readHistory } from './history';
import { buildFingerprint, withObservedModels } from './fingerprint';
import type { SuiteRun } from './types';

// Fixed historical timestamp (no wall clock involved).
const AT = '2015-03-01T00:00:00.000Z';
const fp = withObservedModels(buildFingerprint({
  suite: 's', kind: 'model', config: 'luna-low', cases: [{ id: 'a' }, { id: 'b' }],
  parts: { models: ['gpt-x'], prompts: { a: 'SECRET PROMPT TEXT about Acme Corp', b: 'other' }, configDefinition: { model: 'gpt-x' } },
  git: { sha: 'abc', dirty: false },
}), [{ models: ['gpt-x'] }]);

const run: SuiteRun = {
  suite: 's', kind: 'model', config: 'luna-low', sha: 'abc', at: AT, runs_per_case: 3, stopped: null, fingerprint: fp,
  results: [
    { id: 'a', pass: false, blocker: true, held_out: false, runs: 3, passes: 2, score: 1, max: 2, axes: { correctness: false, grounding: true },
      failures: ['answer quoted jane.doe@widgets-inc.com and "the incumbent is Acme"'], cost_usd: 0.0123, ttft_ms: 900, latency_ms: 4000, error: null, models: ['gpt-x'] },
    { id: 'b', pass: null, blocker: false, held_out: true, runs: 1, passes: 0, failures: [], cost_usd: null, ttft_ms: null, latency_ms: null,
      error: 'upstream 500 with body {"user":"someone@widgets-inc.com"}' },
  ],
};

describe('eval run history', () => {
  it('keeps the measurable facts per case', () => {
    const e = historyEntry(run, { partial: false });
    expect(e.cases[0]).toEqual({ id: 'a', pass: false, score: 1, max: 2, axes: { correctness: false, grounding: true }, runs: 3, passes: 2,
      blocker: true, held_out: false, cost_usd: 0.0123, ttft_ms: 900, latency_ms: 4000, failure_count: 1, errored: false });
    expect(e.cases[1]).toMatchObject({ id: 'b', pass: null, cost_usd: null, ttft_ms: null, errored: true, failure_count: 0 });
    expect(e.summary).toMatchObject({ cases: 2, passed: 0, failed: 1, ungraded: 1, cost_unmeasured: 1, ttft_p50_ms: 900 });
    expect(e.fingerprint?.id).toBe(fp.id);
    expect(e.fingerprint?.models.observed).toEqual(['gpt-x']);
  });

  it('stores NO prompt, answer, failure or error text (public repository)', () => {
    const text = JSON.stringify(historyEntry(run, { partial: false }));
    for (const leak of ['SECRET PROMPT TEXT', 'Acme', 'jane.doe', 'widgets-inc.com', 'upstream 500', 'someone@']) {
      expect(text, leak).not.toContain(leak);
    }
  });

  it('does not copy fields it does not know (a new run field can never leak by accident)', () => {
    const extra = { ...run, results: [{ ...run.results[0], answer: 'LEAKED ANSWER', host: 'https://x.vercel.app' } as never] };
    expect(JSON.stringify(historyEntry(extra, { partial: false }))).not.toMatch(/LEAKED ANSWER|vercel\.app/);
  });

  it('marks a partial (--only) run and a stopped run', () => {
    expect(historyEntry({ ...run, stopped: 'budget reached' }, { partial: true })).toMatchObject({ partial: true, stopped: true });
  });

  it('appends one line per run and reads them back oldest first; a corrupt line is reported, not dropped silently', () => {
    const dir = mkdtempSync(join(tmpdir(), 'eval-history-'));
    try {
      const p = historyPath(dir, 's');
      expect(p).toBe(join(dir, 'evals', 'history', 's.jsonl'));
      appendHistory(p, historyEntry(run, { partial: false }));
      appendFileSync(p, '{not json\n');
      appendHistory(p, historyEntry({ ...run, at: '2015-03-02T00:00:00.000Z' }, { partial: false }));
      const { entries, bad } = readHistory(p);
      expect(entries.map((e) => e.at)).toEqual([AT, '2015-03-02T00:00:00.000Z']);
      expect(bad).toEqual([2]);
      expect(readHistory(join(dir, 'nope.jsonl'))).toEqual({ entries: [], bad: [] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
