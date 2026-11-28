import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import OutcomeStory from '@/components/public-site/OutcomeStory';
import { PLACEHOLDER_OUTCOME } from './worked-outcomes-placeholder';
import {
  MAX_PARAGRAPH_CHARS,
  PERMISSION_SURFACES,
  WORKED_OUTCOMES,
  displayName,
  hasPermission,
  isPublishable,
  noPermission,
  publishBlockers,
  publishedOutcome,
  publishedOutcomes,
  type WorkedOutcome,
} from './worked-outcomes';

/** A story that meets every rule (test data only, not a customer). */
const ok: WorkedOutcome = {
  ...PLACEHOLDER_OUTCOME,
  slug: 'ok',
  companyName: 'Acme Federal',
  specifics: { office: 'Naval Facilities Engineering Systems Command Southeast' },
  permission: { ...noPermission(), website: { status: 'granted', reference: 'email thread' } },
};

describe('worked outcomes: Eric\'s rules', () => {
  it('the registry ships empty, so no outcome page is served', () => {
    expect(WORKED_OUTCOMES).toEqual([]);
    expect(publishedOutcomes()).toEqual([]);
    expect(publishedOutcome('example')).toBeNull();
  });

  it('every registry entry (when added) meets every rule', () => {
    for (const o of WORKED_OUTCOMES) expect(publishBlockers(o)).toEqual([]);
  });

  it('a story meeting every rule is publishable', () => {
    expect(publishBlockers(ok)).toEqual([]);
  });

  it('rule 5: written permission per surface; another surface never counts for the website', () => {
    expect(PERMISSION_SURFACES).toEqual(['live_session', 'youtube', 'website', 'linkedin']);
    const youtubeOnly = { ...ok, permission: { ...noPermission(), youtube: { status: 'granted' as const, reference: 'email' } } };
    expect(hasPermission(youtubeOnly, 'youtube')).toBe(true);
    expect(isPublishable(youtubeOnly)).toBe(false);
    expect(isPublishable({ ...ok, permission: { ...noPermission(), website: { status: 'asked' } } })).toBe(false);
    expect(isPublishable({ ...ok, permission: { ...noPermission(), website: { status: 'granted', reference: ' ' } } })).toBe(false);
  });

  it('rule 2: specifics or it does not run', () => {
    expect(publishBlockers({ ...ok, specifics: {} })).toContain('no specifics (office, contract, amount or date)');
    expect(isPublishable({ ...ok, specifics: { contract: 'N69450-25-D-0012' } })).toBe(true);
  });

  it('rule 3: a win needs a linked award record', () => {
    const won = { ...ok, whereItStands: { stage: 'won' as const, detail: 'Awarded.' } };
    expect(publishBlockers(won)).toContain('claims a win without a linked award record');
    expect(isPublishable({ ...won, sources: [{ label: 'USAspending award', url: 'https://www.usaspending.gov/award/x', kind: 'award_record' as const }] })).toBe(true);
  });

  it('four short paragraphs: none empty, none long', () => {
    expect(publishBlockers({ ...ok, whatTheyDid: '' })).toContain('Did is empty');
    expect(publishBlockers({ ...ok, beliefBefore: 'x'.repeat(MAX_PARAGRAPH_CHARS + 1) })).toContain('Before is longer than a short paragraph');
  });

  it('the company is named only with website permission that includes being named', () => {
    expect(displayName(ok)).toBe(ok.descriptor);
    expect(displayName({ ...ok, namedOnWebsite: true })).toBe('Acme Federal');
    expect(displayName({ ...ok, namedOnWebsite: true, permission: noPermission() })).toBe(ok.descriptor);
  });

  it('capture fields: belief before, specific finding, per-surface permission, a 60-day follow-up, nothing given', () => {
    expect(PLACEHOLDER_OUTCOME).toMatchObject({ consideration: 'none', followUp: { afterDays: 60 } });
    for (const k of ['beliefBefore', 'specificFinding', 'whatTheyDid', 'permission'] as const) expect(PLACEHOLDER_OUTCOME).toHaveProperty(k);
  });

  it('the placeholder is not publishable, has no figures, and is never in the registry', () => {
    expect(isPublishable(PLACEHOLDER_OUTCOME)).toBe(false);
    expect(JSON.stringify(PLACEHOLDER_OUTCOME)).not.toMatch(/\$\d|\d{3,}/);
    expect(readFileSync(join(process.cwd(), 'src/lib/public-site/worked-outcomes.ts'), 'utf8')).not.toContain('PLACEHOLDER_OUTCOME');
  });
});

describe('OutcomeStory template', () => {
  const html = renderToStaticMarkup(createElement(OutcomeStory, { outcome: PLACEHOLDER_OUTCOME }));

  it('rule 1: Before → Found → Did → Where it stands, in that order', () => {
    const order = ['Before', 'What Mindy found', 'What they did', 'Where it stands'].map((h) => html.indexOf(`>${h}<`));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('rule 4: found and did are separate paragraphs', () => {
    expect(html).toContain(`<p class="mp-prose" style="margin:12px 0 0">${PLACEHOLDER_OUTCOME.specificFinding.replace(/’/g, '’')}</p>`);
    expect(html.indexOf(PLACEHOLDER_OUTCOME.specificFinding)).toBeLessThan(html.indexOf(PLACEHOLDER_OUTCOME.whatTheyDid));
  });

  it('one h1, the stage chip, sources; no images (never a logo carousel)', () => {
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toContain('Pursuing');
    expect(html).toContain('>Sources<');
    expect(html).not.toMatch(/<img|<svg/);
  });

  it('the placeholder renders only on the design-fixture page, never under /customers', () => {
    const fixture = readFileSync(join(process.cwd(), 'src/app/design-fixtures/worked-outcome/page.tsx'), 'utf8');
    const route = readFileSync(join(process.cwd(), 'src/app/customers/outcomes/[slug]/page.tsx'), 'utf8');
    expect(fixture).toContain('PLACEHOLDER_OUTCOME');
    expect(route).not.toContain('PLACEHOLDER_OUTCOME');
    expect(route).toContain('dynamicParams = false');
  });
});
