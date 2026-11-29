// @vitest-environment jsdom
import { describe, expect, it, beforeEach } from 'vitest';
import { act } from 'react';
import { confirmDialog, noticeDialog } from './ConfirmDialog';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const dialog = () => document.querySelector('[role="alertdialog"]') as HTMLElement | null;
const buttons = () => Array.from(dialog()!.querySelectorAll('button')) as HTMLButtonElement[];
const key = (k: string, shift = false) => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey: shift, bubbles: true, cancelable: true }));

function open<T>(p: () => Promise<T>): Promise<T> {
  let promise!: Promise<T>;
  act(() => { promise = p(); });
  return promise;
}

describe('confirmDialog', () => {
  beforeEach(() => { document.body.innerHTML = '<button id="opener">Archive</button>'; (document.getElementById('opener') as HTMLElement).focus(); });

  it('is an accessible alertdialog with the given wording', async () => {
    const p = open(() => confirmDialog({ title: 'Archive this capability?', message: 'You can restore it later.', confirmLabel: 'Archive', cancelLabel: 'Keep it', danger: true }));
    const d = dialog()!;
    expect(d.getAttribute('aria-modal')).toBe('true');
    expect(document.getElementById(d.getAttribute('aria-labelledby')!)!.textContent).toBe('Archive this capability?');
    expect(document.getElementById(d.getAttribute('aria-describedby')!)!.textContent).toBe('You can restore it later.');
    expect(buttons().map((b) => b.textContent)).toEqual(['Keep it', 'Archive']);
    act(() => { key('Escape'); });
    await expect(p).resolves.toBe(false);
  });

  it('a destructive dialog starts on the safe button, so an early Enter cancels', async () => {
    const p = open(() => confirmDialog({ title: 'Remove this partner?', confirmLabel: 'Remove', danger: true }));
    expect(document.activeElement!.textContent).toBe('Cancel');
    act(() => { (document.activeElement as HTMLButtonElement).click(); });   // Enter on a focused button clicks it
    await expect(p).resolves.toBe(false);
  });

  it('a non-destructive dialog starts on the primary button; choosing it resolves true', async () => {
    const p = open(() => confirmDialog({ title: 'Replace this section with a new draft?', confirmLabel: 'Replace' }));
    expect(document.activeElement!.textContent).toBe('Replace');
    act(() => { buttons()[1].click(); });
    await expect(p).resolves.toBe(true);
  });

  it('Tab and Shift+Tab stay inside the dialog', async () => {
    const p = open(() => confirmDialog({ title: 'Revoke this key?', confirmLabel: 'Revoke key', danger: true }));
    const [cancel, ok] = buttons();
    ok.focus(); key('Tab');
    expect(document.activeElement).toBe(cancel);
    key('Tab', true);
    expect(document.activeElement).toBe(ok);
    act(() => { key('Escape'); });
    await p;
  });

  it('closing removes the dialog and returns focus to the opener', async () => {
    const p = open(() => confirmDialog({ title: 'Delete this comment?', confirmLabel: 'Delete', danger: true }));
    act(() => { key('Escape'); });
    await p;
    expect(dialog()).toBeNull();
    expect(document.querySelector('[data-confirm-dialog-host]')).toBeNull();
    expect(document.activeElement!.id).toBe('opener');
  });

  it('a click on the backdrop cancels', async () => {
    const p = open(() => confirmDialog({ title: 'Remove?' }));
    act(() => { document.querySelector('[data-testid="confirm-dialog-overlay"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
    await expect(p).resolves.toBe(false);
  });
});

describe('noticeDialog', () => {
  it('one OK button; the backdrop does not dismiss it; OK resolves', async () => {
    const p = open(() => noticeDialog({ title: 'Couldn’t save', message: 'Check your connection and try again.' }));
    expect(buttons().map((b) => b.textContent)).toEqual(['OK']);
    act(() => { document.querySelector('[data-testid="confirm-dialog-overlay"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
    expect(dialog()).not.toBeNull();
    act(() => { buttons()[0].click(); });
    await expect(p).resolves.toBeUndefined();
    expect(dialog()).toBeNull();
  });
});
