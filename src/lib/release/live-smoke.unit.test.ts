/**
 * The scheduled smoke job must run the live tests. The default Vitest config
 * excludes *.live.test.*, and its comment says those files run under
 * vitest.live.config.ts. A bare `vitest run` of that glob executes nothing.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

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
