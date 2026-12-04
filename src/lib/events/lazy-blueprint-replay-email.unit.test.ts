import { describe, expect, it } from 'vitest';
import { LAZY_BLUEPRINT_REPLAY_URL, renderLazyBlueprintReplay } from './lazy-blueprint-replay-email';
import { UNSUBSCRIBE_URL_PLACEHOLDER } from '@/lib/email/unsubscribe';

describe('lazy blueprint replay email', () => {
  it('links the YouTube replay and the credit claim page, with an unsubscribe link', () => {
    const r = renderLazyBlueprintReplay('Ana');
    expect(r.subject).toBe("The replay is up: The Lazy Contractor's Blueprint");
    expect(LAZY_BLUEPRINT_REPLAY_URL).toBe('https://youtu.be/DxFM8EZBlUI');
    expect(r.html).toContain(`href="${LAZY_BLUEPRINT_REPLAY_URL}"`);
    expect(r.html).toContain('href="https://getmindy.ai/lazy-contractors-blueprint/claim"');
    expect(r.html).toContain(UNSUBSCRIBE_URL_PLACEHOLDER);
    expect(r.text).toContain(LAZY_BLUEPRINT_REPLAY_URL);
    expect(r.text).toContain(UNSUBSCRIBE_URL_PLACEHOLDER);
    expect(r.html).toContain('Hi Ana,');
  });
  it('escapes names and falls back to "there"', () => {
    expect(renderLazyBlueprintReplay('<b>').html).toContain('Hi &lt;b&gt;,');
    expect(renderLazyBlueprintReplay('').html).toContain('Hi there,');
  });
});
