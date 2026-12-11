import { describe, expect, it } from 'vitest';
import { decideFromAnswer, FinderDecisionError, webFallbackForUnknown, webFallbackPrompt, type TextCaller } from './followon-web-fallback';
import type { FollowOnParentRecord } from './followon-match';

const parent: FollowOnParentRecord = {
  piid: 'FA680018C0001', incumbent_name: 'ACME TRAINING SYSTEMS LLC', incumbent_uei: 'AAAABBBBCCCC',
  naics_code: '611512', psc_code: 'U006', awarding_sub_agency: 'Department of the Air Force', awarding_office: 'FA6800',
  description: 'B-1/B-52 contract aircrew training', place_of_performance_state: 'TX',
  period_of_performance_current_end: '2023-05-31', period_of_performance_start: '2018-06-01',
};
const answer = (o: Record<string, unknown>) => ({ found: true, followon_piid: null, winner: null, incumbent_kept: null, source: null, ...o });
const stub = (text: string): TextCaller & { calls: number } => {
  const s = { calls: 0, async call() { s.calls++; return { text }; } };
  return s;
};

describe('followon web fallback: never overwrites a finder decision', () => {
  it.each(['kept', 'lost'] as const)('refuses a finder %s without calling the model', async (outcome) => {
    const c = stub('{}');
    await expect(webFallbackForUnknown(parent, outcome, c)).rejects.toBeInstanceOf(FinderDecisionError);
    expect(c.calls).toBe(0);
  });
  it.each(['unknown', 'incomplete'] as const)('runs on a finder %s', async (outcome) => {
    const c = stub(JSON.stringify(answer({ incumbent_kept: false, winner: 'CREEK TECHNOLOGIES COMPANY', followon_piid: 'FA680023C0002', source: 'https://www.usaspending.gov/award/x' })));
    const r = await webFallbackForUnknown(parent, outcome, c);
    expect(c.calls).toBe(1);
    expect(r).toMatchObject({ outcome: 'lost', winner: 'CREEK TECHNOLOGIES COMPANY', followon_piid: 'FA680023C0002' });
  });
});

describe('followon web fallback: a decision must be grounded, else unknown', () => {
  it('no parseable answer -> unknown', () => {
    expect(decideFromAnswer(parent, null).outcome).toBe('unknown');
  });
  it('model could not tell -> unknown', () => {
    expect(decideFromAnswer(parent, answer({ incumbent_kept: null, source: 'https://x.gov/a' })).outcome).toBe('unknown');
  });
  it('a decisive call without a source URL -> unknown', () => {
    const r = decideFromAnswer(parent, answer({ incumbent_kept: false, winner: 'OTHER CO', source: 'SAM.gov' }));
    expect(r).toMatchObject({ outcome: 'unknown', reasons: ['decisive call without a source URL'] });
  });
  it('kept without a named follow-on award -> unknown', () => {
    expect(decideFromAnswer(parent, answer({ incumbent_kept: true, source: 'https://x.gov/a' })).outcome).toBe('unknown');
  });
  it('kept naming the parent itself -> unknown', () => {
    expect(decideFromAnswer(parent, answer({ incumbent_kept: true, followon_piid: 'FA6800-18-C-0001', source: 'https://x.gov/a' })).outcome).toBe('unknown');
  });
  it('kept but the named winner is another company -> unknown (self-contradiction)', () => {
    const r = decideFromAnswer(parent, answer({ incumbent_kept: true, followon_piid: 'FA680023C0002', winner: 'CREEK TECHNOLOGIES COMPANY', source: 'https://x.gov/a' }));
    expect(r.outcome).toBe('unknown');
  });
  it('kept with award, matching winner and source -> kept', () => {
    const r = decideFromAnswer(parent, answer({ incumbent_kept: true, followon_piid: 'FA680023C0002', winner: 'Acme Training Systems, L.L.C.', source: 'https://www.usaspending.gov/award/y' }));
    expect(r).toMatchObject({ outcome: 'kept', followon_piid: 'FA680023C0002' });
  });
  it('lost without a named winner -> unknown', () => {
    expect(decideFromAnswer(parent, answer({ incumbent_kept: false, source: 'https://x.gov/a' })).outcome).toBe('unknown');
  });
  it('lost naming the incumbent as winner -> unknown', () => {
    expect(decideFromAnswer(parent, answer({ incumbent_kept: false, winner: 'ACME TRAINING SYSTEMS', source: 'https://x.gov/a' })).outcome).toBe('unknown');
  });
});

describe('followon web fallback prompt', () => {
  it('uses the parent facts (T4 web-arm prompt)', () => {
    const { system, user } = webFallbackPrompt(parent);
    expect(system).toMatch(/web search/);
    expect(user).toContain('Contract: FA680018C0001');
    expect(user).toContain('Incumbent: ACME TRAINING SYSTEMS LLC');
    expect(user).toContain('Period of performance: 2018-06-01 to 2023-05-31');
  });
});

describe('followon web fallback: not wired into any product path', () => {
  it('no file under src/ imports it except its own test', async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const { join } = await import('node:path');
    const hits: string[] = [];
    const walk = (d: string) => {
      for (const n of readdirSync(d)) {
        const p = join(d, n);
        if (statSync(p).isDirectory()) { if (n !== 'node_modules') walk(p); continue; }
        if (!/\.(ts|tsx|mts)$/.test(n) || /followon-web-fallback(\.unit\.test)?\.ts$/.test(n)) continue;
        if (readFileSync(p, 'utf8').includes('followon-web-fallback')) hits.push(p);
      }
    };
    walk(join(process.cwd(), 'src'));
    // Wiring it into a sync, cron, MCP tool or page needs a reviewer decision first (B2 step 6): update this test then.
    expect(hits).toEqual([]);
  });
});
