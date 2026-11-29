// @vitest-environment jsdom
/**
 * The last native browser pop-ups on the Map (#2588 scoped them out): the sign-in fallback confirm and the
 * copy-link fallback prompt now use the in-page dialog (Agent 4, 2026-11-29). The native call survives only
 * as a last resort when the dialog script is missing.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MAP_DIALOG_JS } from './map-dialog';

const MAP = readFileSync(join(__dirname, 'route.ts'), 'utf8');
function slice(start: string, end: string) {
  const a = MAP.indexOf(start); const b = MAP.indexOf(end, a);
  if (a < 0 || b < 0) throw new Error(`marker not found: ${start}`);
  return MAP.slice(a, b).replace(/\\\\/g, '\\');
}

describe('sign-in fallback (no sign-in modal on the page)', () => {
  const SRC = slice('  window.requireSignIn=function(actionPhrase, onSuccess){', '  // Gate a "respond" LINK');
  function run(answer: unknown) {
    const dialogs: Array<Record<string, unknown>> = [];
    const win: Record<string, unknown> = {
      __mdDialog: (o: Record<string, unknown>, cb: (r: unknown) => void) => { dialogs.push(o); cb(answer); },
    };
    const loc = { pathname: '/opportunity-map', search: '?q=cyber', href: '' };
    const confirm = vi.fn(() => true);
    new Function('window', 'tok', 'email', 'location', 'confirm', SRC)(win, () => null, () => '', loc, confirm);
    const r = (win.requireSignIn as (p: string) => unknown)('track this recompete');
    return { r, dialogs, loc, confirm };
  }

  it('asks in an in-page dialog, never the browser confirm, and returns null at once', () => {
    const { r, dialogs, confirm } = run(null);
    expect(r).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
    expect(dialogs[0]).toMatchObject({ title: 'Sign in to track this recompete?', okLabel: 'Sign in', cancelLabel: 'Not now' });
  });

  it('Sign in goes to /app with the page to come back to; Not now stays put', () => {
    expect(run({}).loc.href).toBe('/app?next=' + encodeURIComponent('/opportunity-map?q=cyber'));
    expect(run(null).loc.href).toBe('');
  });
});

describe('copy-link fallback (no clipboard, no share sheet)', () => {
  it('opens the in-page dialog with the link read-only and pre-selected, one Done button', () => {
    expect(MAP).toContain("window.__mdDialog({title:'Copy this link',message:'The link is selected. Copy it, then press Done.',input:{label:'Link',value:url,readOnly:true},okLabel:'Done',hideCancel:true},function(){});");
    new Function(MAP_DIALOG_JS)();
    const url = 'https://getmindy.ai/opportunity-map?opp=abc&src=share';
    (window as unknown as { __mdDialog: (o: unknown, cb: () => void) => void }).__mdDialog(
      { title: 'Copy this link', input: { label: 'Link', value: url, readOnly: true }, okLabel: 'Done', hideCancel: true }, () => {});
    const input = document.querySelector('.md-box input') as HTMLInputElement;
    expect(input.readOnly).toBe(true);
    expect(input.value).toBe(url);
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(url.length);
    expect(document.querySelectorAll('.md-box button')).toHaveLength(1);
  });
});

describe('no bare native pop-up left on the Map page', () => {
  it('every remaining confirm/prompt is only the last-resort branch after __mdDialog', () => {
    const lines = MAP.split('\n').filter((l) => /(^|[^.\w])(window\.)?(prompt|confirm)\(/.test(l) && !/^\s*(\/\/|\*)/.test(l));
    for (const l of lines) expect(l).toMatch(/^\s*else (if\()?/);
    expect(lines.length).toBe(2);
  });
});
