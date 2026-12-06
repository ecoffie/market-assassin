import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DEPLOY_GRACE_MS, serveVerdict } from './serves-main';

const workflow = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../.github/workflows/prod-serves-main.yml'), 'utf8');

describe('production serving main', () => {
  it('an unreadable serving commit is unknown, not a mismatch, and a firewall challenge is neither', () => {
    expect(serveVerdict(null, false, DEPLOY_GRACE_MS + 1)).toBe('unknown');
    expect(serveVerdict(null, false, DEPLOY_GRACE_MS + 1, true)).toBe('firewall');
  });
  it('a miss while main is still inside the deploy grace is deferred', () => {
    expect(serveVerdict('abc', false, 5 * 60_000)).toBe('deferred');
  });
  it('a miss after the grace is a mismatch, and containment is a match', () => {
    expect(serveVerdict('abc', false, DEPLOY_GRACE_MS)).toBe('mismatch');
    expect(serveVerdict('abc', true, 60_000)).toBe('match');
  });

  it('the serve step has GH_TOKEN, and only a mismatch opens the issue', () => {
    const serve = workflow.slice(workflow.indexOf('id: serve'), workflow.indexOf('Open or update the mismatch issue'));
    expect(serve).toMatch(/GH_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/);
    expect(serve).toMatch(/result=unknown/);
    expect(serve).toMatch(/result=deferred/);
    expect(serve).toMatch(/result=firewall/);
    expect(workflow).toMatch(/Report a firewall challenge/);
    expect(workflow).toMatch(/if: steps\.serve\.outputs\.result == 'mismatch'/);
    expect(workflow).not.toMatch(/steps\.serve\.outcome/);
  });
});
