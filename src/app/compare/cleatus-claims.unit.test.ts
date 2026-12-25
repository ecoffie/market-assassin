import { describe, expect, it } from 'vitest';
import { getCompetitor } from '@/data/competitors';
import { PRO_MONTHLY_CREDITS } from '@/lib/mcp/packages';
import { metadata as mcp } from '@/app/mcp/page';
import { metadata as mcpTools } from '@/app/mcp/tools/layout';

/** Prices read from cleat.ai/pricing on 2026-12-25: CLEATUS costs less at the entry level. */
describe('/compare/cleatus', () => {
  const c = getCompetitor('cleatus')!;
  const copy = JSON.stringify(c);

  it('never claims Mindy is cheaper, and says CLEATUS costs less', () => {
    expect(copy).not.toMatch(/mindy is cheaper|cheaper than cleatus/i);
    expect(c.faqs.find((f) => f.q === 'Is CLEATUS cheaper than Mindy?')?.a).toMatch(/^At the entry level, yes\./);
  });

  it('says Mindy is federal only', () => {
    expect(c.rows).toContainEqual(['Coverage', 'Federal, state and local', 'Federal only']);
  });

  it('quotes the Pro credit allowance Mindy actually grants', () => {
    expect(copy).toContain(`${PRO_MONTHLY_CREDITS.toLocaleString('en-US')} credits`);
  });

  it('uses no em dashes', () => {
    expect(copy).not.toContain('\u2014');
  });
});

describe('"cheaper than" keywords', () => {
  it('HigherGov Starter is $500/yr, so its page cannot target "cheaper than highergov"', () => {
    expect(getCompetitor('highergov')!.keywords).not.toContain('cheaper than highergov');
  });
});

describe('MCP pages have their own search title and description', () => {
  it.each([['/mcp', mcp], ['/mcp/tools', mcpTools]] as const)('%s', (_path, md) => {
    expect(String(md.title)).toMatch(/^Mindy MCP/);
    expect(String(md.description).length).toBeGreaterThan(80);
    expect(String(md.description).length).toBeLessThanOrEqual(170);
  });
});
