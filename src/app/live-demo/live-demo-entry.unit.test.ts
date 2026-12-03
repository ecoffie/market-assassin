import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

// "Try it live" (2026-11-30): the homepage hero and /pricing both lead to /live-demo.
describe('Try it live entry points', () => {
  it('the homepage hero has "Try it live" next to "Find my contracts"', () => {
    const home = readFileSync('src/app/home/page.tsx', 'utf8');
    expect(home).toMatch(/data-trial=\\"home_hero\\">Find my contracts<\/a><a class=\\"btn btn-ghost btn-big\\" href=\\"\/live-demo\\" data-demo=\\"home_hero\\">Try it live<\/a>/);
  });
  it('/pricing shows the product loops with a reduced-motion still and links to the live demo', () => {
    const pia = readFileSync('src/components/public-site/pricing/PricingInAction.tsx', 'utf8');
    expect(pia).toContain('autoPlay muted loop playsInline preload="metadata"');
    expect(pia).toContain('prefers-reduced-motion: reduce');
    expect(pia).toContain('href="/live-demo"');
    expect(readFileSync('src/app/pricing/page.tsx', 'utf8')).toContain('<PricingInAction />');
  });
  it('the page description and the /pricing link do not promise "no sign-up" (the tour asks for a work email)', async () => {
    const { metadata } = await import('./page');
    expect(metadata.description).toContain('Just a work email, no password or card.');
    expect(String(metadata.description).toLowerCase()).not.toContain('no sign-up');
    const pia = readFileSync('src/components/public-site/pricing/PricingInAction.tsx', 'utf8');
    expect(pia).toContain('<a href="/live-demo">Try it live, no password or card</a>');
    expect(pia.toLowerCase()).not.toContain('no sign-up');
  });
});
