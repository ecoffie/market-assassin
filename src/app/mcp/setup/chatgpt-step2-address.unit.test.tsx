import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import McpSetupPage from './page';
import { SETUP_MCP_URL } from './setup-copy';

/**
 * Beginner check (2026-12-02): ChatGPT step 2 said "Go back to Plugins" although no earlier
 * ChatGPT step sends the reader to Plugins, and said to paste "the address below" when no
 * address appeared below that step (it is only at the top of the page). Step 2 must match the
 * real flow and carry the address, with the same Copy address button, inside the step.
 */
function chatgptStep2(): string {
  const html = renderToStaticMarkup(<McpSetupPage />);
  const section = html.slice(html.indexOf('id="chatgpt"'));
  const start = section.indexOf('<li>', section.indexOf('<ol'));
  const second = section.indexOf('<li>', start + 1);
  const third = section.indexOf('<li>', second + 1);
  return section.slice(second, third);
}

describe('ChatGPT step 2 wording and address', () => {
  it('does not say "Go back" or point to an address "below" that is not there', () => {
    const step = chatgptStep2();
    expect(step).not.toMatch(/Go back/i);
    expect(step).not.toMatch(/address below/i);
    expect(step).toContain('Open Plugins and add Mindy');
  });

  it('shows the connector address with a Copy address button inside the step', () => {
    const step = chatgptStep2();
    expect(step).toContain('data-testid="step-address"');
    expect(step).toContain(`<code`);
    expect(step).toContain(SETUP_MCP_URL);
    expect(step).toMatch(/<button[^>]*aria-label="Copy the address https:\/\/mcp\.getmindy\.ai\/mcp"[^>]*>Copy address<\/button>/);
  });

  it('only step 2 of ChatGPT carries the in-step address (Claude adds Mindy from the directory)', () => {
    const html = renderToStaticMarkup(<McpSetupPage />);
    expect(html.split('data-testid="step-address"').length - 1).toBe(1);
  });
});
