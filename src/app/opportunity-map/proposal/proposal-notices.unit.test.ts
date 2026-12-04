/**
 * Proposal workspace pop-ups (Agent 4, 2026-11-29): the seven native alert() calls on the Map proposal
 * workspace are in-page dialogs now (MAP_DIALOG_SCRIPT via window.__mdNotice / window.__mdDialog).
 * Native alert() survives only as the last-resort branch when the dialog script failed to load.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { GET } from './route';

const SRC = readFileSync(join(__dirname, 'route.ts'), 'utf8');

async function page(): Promise<string> {
  const res = await GET();
  return res.text();
}

describe('proposal workspace notices', () => {
  it('ships the shared dialog and the notice helper', async () => {
    const html = await page();
    expect(html).toContain('window.__mdDialog=');
    expect(html).toContain('window.__mdNotice=function(title,msg)');
  });

  it('has no bare alert/confirm/prompt outside a fallback branch', () => {
    const calls = SRC.split('\n').flatMap((line, i) =>
      [...line.matchAll(/(?:^|[^.\w$])(?:window\.)?(alert|confirm|prompt)\(/g)].map((m) => ({ i: i + 1, line, at: m.index ?? 0 })));
    for (const c of calls) {
      // Each surviving native call must sit in an else-branch that runs only when __mdDialog is missing.
      const before = c.line.slice(0, c.at);
      expect(before, `line ${c.i}`).toMatch(/else\s*\{[^{}]*$/);
    }
    expect(calls.length).toBeLessThanOrEqual(3);
  });

  it('uses specific titles for each former alert', () => {
    for (const t of [
      'Workspace link copied',
      'Complete your company profile',
      'Custom sections live in Proposals',
      'Select a section to draft first',
      'build this section',
      'All drafted sections are complete',
      'Not ready to review yet',
    ]) expect(SRC).toContain(t);
    // Add section offers a choice instead of forcing a redirect.
    expect(SRC).toMatch(/okLabel:'Open Proposals',cancelLabel:'Stay here'/);
  });

  it('every inline script parses', async () => {
    const html = await page();
    const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    expect(scripts.length).toBeGreaterThan(3);
    for (const s of scripts) expect(() => new vm.Script(s)).not.toThrow();
  });
});
