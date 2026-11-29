/**
 * Vault and Library use the in-app ConfirmDialog / noticeDialog / toast instead of the browser's
 * confirm() and alert() (Agent 4, 2026-11-29). Destructive actions are danger dialogs (safe button focused).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) => readFileSync(join(__dirname, f), 'utf8');
const native = (src: string) => src.split('\n').filter((l) => /(^|[^.\w_])(window\.)?(confirm|alert|prompt)\(/.test(l) && !/^\s*(\/\/|\*)/.test(l));

describe('VaultPanel', () => {
  const v = read('VaultPanel.tsx');
  it('has no browser confirm/alert left', () => expect(native(v)).toEqual([]));
  it('every archive/remove is a danger dialog with a named action and "Keep it"', () => {
    for (const t of ['Archive this past performance?', 'Archive this capability?', 'Archive this person?']) {
      expect(v).toContain(`confirmDialog({ title: '${t}', confirmLabel: 'Archive', cancelLabel: 'Keep it', danger: true })`);
    }
    expect(v).toContain("confirmLabel: 'Remove', cancelLabel: 'Keep it', danger: true");
    expect(v.match(/await confirmDialog\(/g)).toHaveLength(4);
  });
  it('errors are in-page notices that keep the reason', () => {
    expect(v.match(/void noticeDialog\(/g)!.length).toBeGreaterThanOrEqual(8);
    expect(v).toContain("title: 'Upload failed', message: e instanceof Error ? e.message : String(e)");
  });
});

describe('LibraryPanel', () => {
  const l = read('LibraryPanel.tsx');
  it('has no browser confirm/alert left', () => expect(native(l)).toEqual([]));
  it('remove is a danger dialog; a failed open is a notice', () => {
    expect(l).toContain("confirmDialog({ title: 'Remove this from your library?', confirmLabel: 'Remove', cancelLabel: 'Keep it', danger: true })");
    expect(l).toContain("noticeDialog({ title: 'Couldn’t open this entry'");
  });
  it('"Copied to clipboard" is a toast, shown only when the copy worked', () => {
    expect(l).toContain("const { showToast } = useToast();");
    expect(l).toContain("navigator.clipboard.writeText(draft).then(");
    expect(l).toContain("showToast({ message: 'Copied to clipboard', variant: 'success', durationMs: 2500 })");
    expect(l).toContain("showToast({ message: 'Couldn’t copy. Select the text and copy it instead.', variant: 'error' })");
  });
});
