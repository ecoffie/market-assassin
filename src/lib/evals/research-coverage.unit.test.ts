import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  coverage, customerInput, customerViolations, demandWeights, drawFromPool, frozenDigest, FROZEN_V3_SHA256, heldOutIds, newNeeded, normPrompt, targetCases, validate, weightedPassRate, HELDOUT_PER_JOB, MIN_CASES_PER_JOB,
  type Candidate, type Job, type PoolPrompt,
} from './research-coverage';

const read = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
const jobsDoc = read('docs/benchmarks/research-coverage/jobs.json');
const jobs: Job[] = jobsDoc.jobs;
const cand = read('docs/benchmarks/research-coverage/candidates.json');
const candidates: Candidate[] = cand.prompts;
const pool: PoolPrompt[] = read('tests/fixtures/ask-mindy-regression-300.json').prompts;

/** Every prompt an earlier research-mode set already used (they were tuned on, so a draw must skip them). */
function earlierPrompts(): Set<string> {
  const s = new Set<string>();
  const add = (xs: { prompt: string }[]) => xs.forEach((x) => s.add(normPrompt(x.prompt)));
  add(read('docs/benchmarks/harness/frozen-v2-2026-12-11.json').held_out_questions);
  add(read('docs/benchmarks/harness/frozen-2026-12-11.json').held_out_questions);
  add(read('tests/fixtures/claude-mcp-baseline/prompts.json').prompts);
  add(read('docs/benchmarks/action-plan/prompts.json').prompts);
  add(read('tests/fixtures/ask-mindy-regression.json').scenarios);
  return s;
}

describe('research-coverage: the committed files follow the rules', () => {
  it('candidates.json is consistent with jobs.json and the pool', () => {
    expect(validate(jobs, candidates, pool)).toEqual([]);
  });

  it('drawn cases are exactly the hash draw, in job order, skipping earlier sets', () => {
    const used = earlierPrompts();
    for (const j of jobs) {
      if (j.blocked) continue;
      const want: string[] = [];
      for (const src of j.pool ?? []) for (const p of drawFromPool(pool, src.category, src.count, used, (src.exclude ?? []).map((x) => x.id))) { used.add(normPrompt(p.prompt)); want.push(`regression-300:${p.id}`); }
      const got = candidates.filter((c) => c.job === j.id && c.source !== 'new').map((c) => c.source);
      expect(got, j.id).toEqual(want);
    }
  });

  it('no candidate repeats an earlier research-mode prompt', () => {
    const used = earlierPrompts();
    expect(candidates.filter((c) => used.has(normPrompt(c.prompt))).map((c) => c.id)).toEqual([]);
  });

  it('earlier cases named in jobs.json exist in their sets', () => {
    const ids: Record<string, Set<string>> = {
      v: new Set(read('docs/benchmarks/harness/frozen-v2-2026-12-11.json').held_out_questions.map((x: { id: string }) => x.id)),
      h: new Set(read('docs/benchmarks/harness/frozen-2026-12-11.json').held_out_questions.map((x: { id: string }) => x.id)),
      bench: new Set(read('tests/fixtures/claude-mcp-baseline/prompts.json').prompts.map((x: { id: string }) => x.id)),
      r10: new Set(read('tests/fixtures/ask-mindy-regression.json').scenarios.map((x: { id: string }) => x.id)),
      ap: new Set(read('docs/benchmarks/action-plan/prompts.json').prompts.map((x: { id: string }) => x.id)),
      routing: new Set(read('evals/cases/ask-mindy-routing.json').cases.map((x: { id: string }) => x.id)),
    };
    for (const j of jobs) for (const e of j.existing) {
      const [set, id] = e.split(':');
      expect(ids[set]?.has(id), `${j.id} ${e}`).toBe(true);
    }
  });

  it('every runnable job reaches the minimum, with held-out cases; blocked jobs say why', () => {
    for (const r of coverage(jobs, candidates)) {
      if (r.blocked) { expect(r.blocked.length).toBeGreaterThan(20); continue; }
      expect(r.total, r.job).toBeGreaterThanOrEqual(MIN_CASES_PER_JOB);
      expect(r.heldout, r.job).toBe(HELDOUT_PER_JOB);
    }
  });

  it('attachments are only the fixture file the runner and grader know', () => {
    for (const c of candidates) for (const a of c.attachments) expect(a).toBe('files/larkspur-capability-statement.txt');
  });

  it('the file opts in to grading the question as customer input', () => {
    expect(cand.question_counts_as_customer_input).toBe(true);
  });
});

describe('research-coverage: rules', () => {
  const p = (id: string, category = 'c', extra: Partial<PoolPrompt> = {}): PoolPrompt => ({ id, category, prompt: `prompt ${id}`, ...extra });

  it('draw skips follow-ups, other categories and used text, and is stable', () => {
    const pl = [p('A'), p('B'), p('C', 'other'), p('D', 'c', { follow_up_of: 'A' }), p('E')];
    const used = new Set([normPrompt('prompt E')]);
    const d = drawFromPool(pl, 'c', 5, used).map((x) => x.id);
    expect(d.sort()).toEqual(['A', 'B']);
    expect(drawFromPool(pl, 'c', 1, new Set()).map((x) => x.id)).toEqual(drawFromPool([...pl].reverse(), 'c', 1, new Set()).map((x) => x.id));
  });

  it('held-out pick does not depend on input order', () => {
    const ids = ['X1', 'X2', 'X3', 'X4', 'X5'];
    expect([...heldOutIds(ids)].sort()).toEqual([...heldOutIds([...ids].reverse())].sort());
    expect(heldOutIds(ids).size).toBe(HELDOUT_PER_JOB);
  });

  it('new cases needed: at least 3, enough to reach 6, none for a blocked job', () => {
    expect(newNeeded({ id: 'a', group: 'find', what: '', existing: [] })).toBe(6);
    expect(newNeeded({ id: 'a', group: 'find', what: '', existing: ['v:1', 'v:2', 'v:3', 'v:4', 'v:5'] })).toBe(3);
    expect(newNeeded({ id: 'a', group: 'find', what: '', existing: [], blocked: 'runner' })).toBe(0);
  });

  it('validate catches a hand-moved split and a changed drawn prompt', () => {
    const job: Job = { id: 'j', group: 'find', what: '', existing: [], pool: [{ category: 'c', count: 1 }] };
    const pl = [p('P1')];
    const ids = ['RC-J1', 'RC-J2', 'RC-J3', 'RC-J4', 'RC-J5', 'RC-J6'];
    const ho = heldOutIds(ids);
    const cs: Candidate[] = ids.map((id, i) => ({ id, job: 'j', split: ho.has(id) ? 'heldout' : 'practice', source: i === 0 ? 'regression-300:P1' : 'new', prompt: i === 0 ? 'prompt P1' : `q${i}`, attachments: [] }));
    expect(validate([job], cs, pl)).toEqual([]);
    const flipped = cs.map((c) => (c.id === 'RC-J1' ? { ...c, split: (c.split === 'heldout' ? 'practice' : 'heldout') as Candidate['split'] } : c));
    expect(validate([job], flipped, pl).some((e) => e.includes('held-out rule'))).toBe(true);
    const edited = cs.map((c) => (c.id === 'RC-J1' ? { ...c, prompt: 'easier prompt' } : c));
    expect(validate([job], edited, pl).some((e) => e.includes('differs'))).toBe(true);
  });

  it('customer input: files only when attached; the question only when the file opts in', () => {
    expect(customerInput({ prompt: 'We are in Norfolk', attachments: [] }, 'FILE', false)).toEqual({ files: '', stated: '' });
    expect(customerInput({ prompt: 'We are in Norfolk', attachments: ['f'] }, 'FILE', false)).toEqual({ files: 'FILE', stated: 'FILE' });
    expect(customerInput({ prompt: 'We are in Norfolk', attachments: [] }, 'FILE', true)).toEqual({ files: '', stated: 'Customer question: We are in Norfolk' });
  });

  it('a figure the customer stated is grounded; a question premise never supports an absence claim', () => {
    const q = customerInput({ prompt: 'We have $3 million bonding. This is a brand new requirement with no incumbent, isn\'t it?', attachments: [] }, '', true);
    const none = { files: '', stated: '' };
    const fig = 'Your $3 million bonding covers this.';
    expect(customerViolations(fig, '', none).length).toBeGreaterThan(0);
    expect(customerViolations(fig, '', q)).toEqual([]);
    const absent = 'Yes. There is no incumbent on this requirement.';
    const withoutQ = customerViolations(absent, '', none);
    expect(withoutQ.length).toBeGreaterThan(0);
    expect(customerViolations(absent, '', q)).toEqual(withoutQ);
  });
});

describe('research-coverage: weighting by real usage', () => {
  const j = (id: string, first: number, later: number, existing = 0): Job => ({ id, group: 'g', what: 'w', existing: Array(existing).fill('v:V1'), demand: { first, later } });

  it('target grows by one case per 5 real messages, never below the minimum', () => {
    expect(targetCases(j('a', 0, 0))).toBe(MIN_CASES_PER_JOB);
    expect(targetCases(j('a', 12, 8))).toBe(MIN_CASES_PER_JOB + 4);
    expect(newNeeded(j('a', 12, 8, 9))).toBe(3);
  });

  it('every runnable job in jobs.json meets its demand target', () => {
    for (const r of coverage(jobs, candidates)) if (!r.blocked) expect(r.total, r.job).toBeGreaterThanOrEqual(r.target);
  });

  it('weights are message shares; an unmeasured job is reported, not scored as zero', () => {
    const w = demandWeights([j('a', 3, 0), j('b', 1, 0), j('c', 0, 0)]);
    expect(w).toEqual({ a: 0.75, b: 0.25, c: 0 });
    expect(weightedPassRate({ a: 1, b: 0 }, w)).toEqual({ rate: 0.75, unmeasured: [] });
    expect(weightedPassRate({ a: 1, b: null }, w)).toEqual({ rate: 1, unmeasured: ['b'] });
    expect(weightedPassRate({}, w)).toEqual({ rate: null, unmeasured: ['a', 'b'] });
  });
});

describe('research-coverage: frozen v3', () => {
  it('candidates.json is the frozen v3 set (a change is a new version in a reviewed PR)', () => {
    expect(cand.status).toMatch(/^FROZEN 2026-12-15/);
    expect(frozenDigest(candidates)).toBe(FROZEN_V3_SHA256);
  });

  it('a reference grounds its figures but never an absence claim', () => {
    const p = { prompt: 'small buys under $15,000?', reference: 'buys under the $25,000 SAM.gov synopsis threshold are often never posted' };
    const input = customerInput(p, '', true);
    expect(input.stated).toContain('$25,000');
    expect(input.files).toBe('');
    expect(customerInput(p, '', false).stated).toBe('');
  });
});
