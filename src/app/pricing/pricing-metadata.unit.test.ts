import { describe, it, expect } from 'vitest';
import { metadata as pricingMetadata } from './page';
import { metadata as govwinMetadata } from '../compare/govwin/page';
import { appPricingFaqs, mcpPricingFaqs } from '@/components/public-site/pricing/faqs';

// Copy that ships to Google and to link previews. No GovWin price is confirmed by Deltek, so none of it
// states one (Eric, 2026-12-26). The rendered page bodies are covered by tests/unit/no-unsourced-numbers.
const description = String(pricingMetadata.description ?? '');

/** Every dollar amount in the text that is not one of Mindy's own plan prices. */
function otherPrices(text: string): string[] {
  const own = new Set(['$149', '$249', '$499']);
  return (text.match(/\$\s?\d[\d,]*(?:\.\d+)?\s?[KkMm]?/g) ?? []).map((p) => p.trim()).filter((p) => !own.has(p));
}

describe('/pricing metadata', () => {
  it('keeps the visible plan prices in the snippet', () => {
    expect(description).toContain('$149/mo');
    // Team: the 2-user seat price when the seat picker is on (as in production), else $499.
    expect(description).toContain(process.env.NEXT_PUBLIC_TEAM_SEAT_PRICING === 'on' ? 'Team from $249/mo' : '$499/mo');
  });

  it.each([
    ['/pricing', pricingMetadata],
    ['/compare/govwin', govwinMetadata],
  ])('%s search and share text states no GovWin or enterprise price', (_path, metadata) => {
    const texts = [metadata.description, metadata.openGraph?.description, metadata.twitter?.description].map((t) => String(t ?? ''));
    for (const text of texts) {
      expect(text.length).toBeGreaterThan(0);
      expect(otherPrices(text)).toEqual([]);
      expect(text).not.toMatch(/\d+\s*x\s+cheaper/i);
    }
  });
});

describe('the GovWin question in the pricing FAQs', () => {
  const lists = {
    app: appPricingFaqs({ proCredits: 1500, teamCredits: 1000 }),
    mcp: mcpPricingFaqs({ signupCredits: 50, proCredits: 1500 }),
  };

  it('the /pricing answer keeps the Mindy price and states no other', () => {
    const faq = lists.app.find((f) => /GovWin/.test(f.q));
    expect(faq?.a).toContain('$149/mo');
    expect(otherPrices(faq?.a ?? '')).toEqual([]);
  });

  it('no pricing FAQ that mentions GovWin states another price', () => {
    const mentions = [...lists.app, ...lists.mcp].filter((f) => /GovWin/.test(f.q + f.a));
    expect(mentions.length).toBeGreaterThan(0);
    for (const f of mentions) expect(otherPrices(f.a)).toEqual([]);
  });
});
