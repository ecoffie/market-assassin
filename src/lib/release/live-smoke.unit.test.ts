/**
 * The scheduled smoke job must run the live tests. The default Vitest config
 * excludes *.live.test.*, and its comment says those files run under
 * vitest.live.config.ts. A bare `vitest run` of that glob executes nothing.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { liveEnvProblem, liveWritesAllowed } from './live-env';

const root = join(__dirname, '../../..');

describe('scheduled decision-chain smoke', () => {
  it('selects the live vitest config before scheduling smoke runs', () => {
    const wf = readFileSync(join(root, '.github/workflows/decision-chain.yml'), 'utf8');
    const smoke = wf.slice(wf.indexOf('live-smoke:'));
    const run = smoke.match(/^\s*run:\s*(.+)$/m)?.[1] ?? '';
    expect(run).toMatch(/--config vitest\.live\.config\.ts/);
    expect(run).toMatch(/src\/mcp\/decision-chain\/\*\.live\.test\.ts/);
    const script = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts['test:chain:live'] as string;
    expect(script).toMatch(/--config vitest\.live\.config\.ts/);
  });
});

describe('live smoke fails closed and spends nothing by default (Reviewer A on #2891)', () => {
  const wf = readFileSync(join(root, '.github/workflows/decision-chain.yml'), 'utf8');
  const smoke = wf.slice(wf.indexOf('  live-smoke:'));

  it('a required run with a missing URL or token is an error, naming the variables and never a value', () => {
    expect(liveEnvProblem({ MCP_LIVE_REQUIRED: '1' })).toMatch(/MCP_LIVE_URL and MCP_LIVE_TOKEN are empty/);
    expect(liveEnvProblem({ MCP_LIVE_REQUIRED: '1', MCP_LIVE_URL: 'https://x', MCP_LIVE_TOKEN: ' ' })).toMatch(/MCP_LIVE_TOKEN is empty/);
    expect(liveEnvProblem({ MCP_LIVE_REQUIRED: '1', MCP_LIVE_URL: '', MCP_LIVE_TOKEN: 'tok-secret-value' })).not.toContain('tok-secret-value');
    expect(liveEnvProblem({ MCP_LIVE_REQUIRED: '1', MCP_LIVE_URL: 'https://x', MCP_LIVE_TOKEN: 't' })).toBeNull();
  });
  it('outside a required run, missing credentials still skip (PR CI stays deterministic)', () => {
    expect(liveEnvProblem({})).toBeNull();
  });
  it('the scheduled job marks the run required', () => {
    expect(smoke).toMatch(/MCP_LIVE_REQUIRED:\s*'1'/);
  });
  it('the daily schedule only runs when the repo variable turns it on', () => {
    expect(smoke).toMatch(/if:\s*\(github\.event_name == 'schedule' && vars\.LIVE_SMOKE_SCHEDULE == 'on'\) \|\| github\.event_name == 'workflow_dispatch'/);
  });
  it('generate_market_report (writes a report row and a public link) is opt-in and never on the schedule', () => {
    expect(liveWritesAllowed({})).toBe(false);
    expect(liveWritesAllowed({ MCP_LIVE_ALLOW_WRITES: '1' })).toBe(true);
    expect(smoke).toMatch(/MCP_LIVE_ALLOW_WRITES: \$\{\{ github\.event_name == 'workflow_dispatch' && inputs\.allow_writes && '1' \|\| '' \}\}/);
    const live = readFileSync(join(root, 'src/mcp/decision-chain/reproductions.live.test.ts'), 'utf8');
    const p11Line = live.split('\n').find((l) => l.includes("'P1-1")) ?? '';
    expect(p11Line).toMatch(/^\s*it\.skipIf\(!liveWritesAllowed\(process\.env\)\)\(/);
    // generate_market_report appears only inside the opt-in P1-1 test.
    expect(live.indexOf("callTool('generate_market_report'")).toBeGreaterThan(live.indexOf("'P1-1"));
    expect(live.split("callTool('generate_market_report'").length - 1).toBe(1);
  });
});
