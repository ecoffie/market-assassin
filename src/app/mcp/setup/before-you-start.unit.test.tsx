import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import McpSetupPage from './page';

/**
 * A newcomer only learned they need a Mindy account (or the trial) at Claude step 5 / ChatGPT
 * step 4, after already opening their AI's settings. The page now says so before any steps.
 */
describe('setup guide: before you start', () => {
  const html = renderToStaticMarkup(<McpSetupPage />);
  const text = html.replace(/<[^>]+>/g, '');

  it('tells a newcomer they need a Mindy account, with the trial link, before the steps', () => {
    const box = html.match(/<div data-testid="setup-before-you-start"[\s\S]*?<\/div>/)?.[0] ?? '';
    expect(box).toContain('Before you start');
    expect(box).toContain('You need a Mindy account to connect.');
    expect(box.replace(/<[^>]+>/g, '')).toContain(
      'New to Mindy? Start a 14-day free trial of Pro or Team first at getmindy.ai/pricing (no charge for 14 days).',
    );
    expect(box).toMatch(/<a [^>]*href="\/pricing"[^>]*>getmindy\.ai\/pricing<\/a>/);
    expect(box).not.toContain('](/pricing)');

    const at = html.indexOf('data-testid="setup-before-you-start"');
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(html.indexOf('id="which-ai"'));
    expect(at).toBeLessThan(html.indexOf('id="claude"'));
    expect(at).toBeLessThan(html.indexOf('data-testid="setup-address-box"'));
  });

  it('keeps the in-step trial mention in both Claude and ChatGPT', () => {
    const sentence = 'New to Mindy? Start a 14-day free trial of Pro or Team first at getmindy.ai/pricing (no charge for 14 days).';
    expect(text.split(sentence).length - 1).toBe(3);
  });
});
