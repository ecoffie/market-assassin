import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
// @ts-expect-error — plain .mjs script, no type declarations
import { prodDeployRefusal } from '../../../scripts/refuse-prod-deploy.mjs';

const repo = path.resolve(__dirname, '../../..');

describe('production deploys are not a package script', () => {
  it('no package.json script passes --prod', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    for (const [name, command] of Object.entries(pkg.scripts)) {
      expect(command, name).not.toMatch(/--prod/);
      expect(command, name).not.toMatch(/--target[= ]+production/i);
      expect(command, name).not.toMatch(/\bvercel\s+(promote|rollback|redeploy|alias)\b/);
    }
    expect(pkg.scripts.deploy).toBe('node scripts/refuse-prod-deploy.mjs');
    expect(pkg.scripts['deploy:preview']).toBe('node scripts/refuse-prod-deploy.mjs');
  });

  it('refuses a production flag and allows a plain preview', () => {
    expect(prodDeployRefusal(['--prod'])).toMatch(/REFUSED/);
    expect(prodDeployRefusal(['promote'])).toMatch(/REFUSED/);
    expect(prodDeployRefusal(['rollback'])).toMatch(/REFUSED/);
    expect(prodDeployRefusal(['redeploy'])).toMatch(/REFUSED/);
    expect(prodDeployRefusal(['--skip-domain'])).toMatch(/REFUSED/);
    expect(prodDeployRefusal([])).toBeNull();
  });

  // Agent 4 review (RED on 7b41bd3b): `--target production` and `--target=production`
  // reached `vercel deploy` and would have aliased getmindy.ai.
  it.each([
    [['--target', 'production']],
    [['--target=production']],
    [['--target', 'PRODUCTION']],
    [['--target=Production']],
    [['--target production']],
    [['--yes', '--target', 'production']],
    [['--prebuilt', '--target=production', '--yes']],
    [['--target']],
    [['--target', '--yes']],
    [['--target=']],
  ])('refuses a production target: %j', (argv) => {
    expect(prodDeployRefusal(argv)).toMatch(/REFUSED/);
  });

  it.each([
    [['--prod']],
    [['--prod=true']],
    [['--PROD']],
    [['--production']],
    [['--prebuilt', '--prod']],
    [['--yes --prod']],
    [['promote', 'dpl_123']],
    [['promote', 'https://mindy-abc.vercel.app', '--yes']],
    [['rollback']],
    [['rollback', 'dpl_123']],
    [['redeploy', 'https://mindy-abc.vercel.app']],
    [['Redeploy']],
    [['alias', 'set', 'mindy-abc.vercel.app', 'getmindy.ai']],
    [['--skip-domain']],
    [['--skip-domain=true']],
  ])('refuses --prod, promote, rollback, redeploy and alias forms: %j', (argv) => {
    expect(prodDeployRefusal(argv)).toMatch(/REFUSED/);
  });

  it.each([
    [[]],
    [['--yes']],
    [['--prebuilt']],
    [['--target', 'preview']],
    [['--target=preview']],
    [['--target', 'staging']],
    [['--archive=tgz']],
    [['--env', 'FOO=production']],
    [['--meta', 'note=prod']],
  ])('allows a preview deploy: %j', (argv) => {
    expect(prodDeployRefusal(argv)).toBeNull();
  });

  it('the CLI exits non-zero and never reaches vercel for a production target', async () => {
    const { spawnSync } = await import('node:child_process');
    const script = path.join(repo, 'scripts/refuse-prod-deploy.mjs');
    for (const argv of [['--target', 'production'], ['--target=production'], ['--prod'], ['promote'], ['rollback'], ['redeploy']]) {
      // PATH is emptied so a regression that falls through to `vercel` fails loudly instead of deploying.
      const r = spawnSync(process.execPath, [script, ...argv], { encoding: 'utf8', env: { PATH: '' } });
      expect(r.status, argv.join(' ')).toBe(1);
      expect(r.stderr, argv.join(' ')).toMatch(/REFUSED/);
    }
  });

  it('rule 15 forbids every form the guard refuses', () => {
    const rules = fs.readFileSync(path.join(repo, 'CLAUDE.md'), 'utf8');
    for (const form of ['vercel --prod', '--target production', 'vercel promote', 'vercel rollback', 'vercel redeploy', 'vercel alias set', '--skip-domain']) {
      expect(rules, form).toContain(form);
    }
  });
});
