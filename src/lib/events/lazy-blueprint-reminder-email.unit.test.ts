import { describe, expect, it } from 'vitest';
import { lazyBlueprintGeneralJoinUrl, renderLazyBlueprintReminder } from './lazy-blueprint-reminder-email';

describe('lazy blueprint join reminder', () => {
  it('puts the personal link on the button and the general link as backup', () => {
    const general = lazyBlueprintGeneralJoinUrl('897 0808 6451');
    expect(general).toBe('https://us06web.zoom.us/j/89708086451');
    const r = renderLazyBlueprintReminder('Ana', 'https://us06web.zoom.us/w/123?tk=abc', general);
    expect(r.subject).toBe('We go live in 30 minutes: your link inside');
    expect(r.html).toContain('href="https://us06web.zoom.us/w/123?tk=abc"');
    expect(r.html).toContain(general);
    expect(r.html).toContain('Hi Ana,');
    expect(r.text).toContain('https://us06web.zoom.us/w/123?tk=abc');
  });
  it('escapes names and falls back to "there"', () => {
    expect(renderLazyBlueprintReminder('<b>', 'https://x', 'https://y').html).toContain('Hi &lt;b&gt;,');
    expect(renderLazyBlueprintReminder('', 'https://x', 'https://y').html).toContain('Hi there,');
  });
});
