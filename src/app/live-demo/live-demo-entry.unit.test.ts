import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

// 2026-12-03: "Try it live" was removed. The front door offers only the free trial and "Book a demo".
const CAL = 'https://calendly.com/admin-getmindy/30min';
describe('Front-door calls to action', () => {
  it('the homepage hero has "Book a demo" next to "Start my 14-day free trial", and no "Try it live"', () => {
    const home = readFileSync('src/app/home/page.tsx', 'utf8');
    expect(home).toContain(`data-trial=\\"home_hero\\">Start my 14-day free trial</a><a class=\\"btn btn-ghost btn-big\\" href=\\"${CAL}\\" target=\\"_blank\\" rel=\\"noopener\\" data-demo=\\"home_hero\\">Book a demo</a>`);
    expect(home).not.toMatch(/>Try it live</);
    expect(home).not.toContain('href=\\"/live-demo\\"');
  });
  it('on a phone the hero buttons stack full width instead of running off the screen', () => {
    const home = readFileSync('src/app/home/page.tsx', 'utf8');
    expect(home).toContain('@media(max-width:620px){.zh .hero .ctas{flex-direction:column;flex-wrap:nowrap;align-items:stretch');
    expect(home).toContain('.zh .hero .ctas .btn-big{width:100%');
  });
  it('/pricing shows the product loops with a reduced-motion still and a "Book a demo" link', () => {
    const pia = readFileSync('src/components/public-site/pricing/PricingInAction.tsx', 'utf8');
    expect(pia).toContain('autoPlay muted loop playsInline preload="metadata"');
    expect(pia).toContain('prefers-reduced-motion: reduce');
    expect(pia).toContain(`href="${CAL}"`);
    expect(pia).not.toContain('>Try it live');
    expect(readFileSync('src/app/pricing/page.tsx', 'utf8')).toContain('<PricingInAction />');
  });
  it('the page description does not promise "no sign-up" (the tour asks for a work email)', async () => {
    const { metadata } = await import('./page');
    expect(metadata.description).toContain('Just a work email, no password or card.');
    expect(String(metadata.description).toLowerCase()).not.toContain('no sign-up');
    const pia = readFileSync('src/components/public-site/pricing/PricingInAction.tsx', 'utf8');
    expect(pia.toLowerCase()).not.toContain('no sign-up');
  });
});
