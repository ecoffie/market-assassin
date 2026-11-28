import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import OutcomeStory from '@/components/public-site/OutcomeStory';
import { PLACEHOLDER_OUTCOME } from './worked-outcomes-placeholder';
import { WORKED_OUTCOMES, displayName, isPublishable, publishedOutcome, publishedOutcomes, type WorkedOutcome } from './worked-outcomes';

const permitted: WorkedOutcome = {
  ...PLACEHOLDER_OUTCOME,
  slug: 'permitted',
  companyName: 'Acme Federal',
  permission: { written: true, reference: 'email thread', scope: 'anonymous' },
};

describe('worked outcomes: no real customer without written permission', () => {
  it('the registry ships empty, so no outcome page is served', () => {
    expect(WORKED_OUTCOMES).toEqual([]);
    expect(publishedOutcomes()).toEqual([]);
    expect(publishedOutcome('example')).toBeNull();
  });

  it('every registry entry (when added) has written permission and a source', () => {
    for (const o of WORKED_OUTCOMES) expect(isPublishable(o)).toBe(true);
  });

  it('the placeholder is not publishable and is never in the registry', () => {
    expect(isPublishable(PLACEHOLDER_OUTCOME)).toBe(false);
    expect(WORKED_OUTCOMES.some((o) => o.slug === PLACEHOLDER_OUTCOME.slug)).toBe(false);
    expect(readFileSync(join(process.cwd(), 'src/lib/public-site/worked-outcomes.ts'), 'utf8')).not.toContain('PLACEHOLDER_OUTCOME');
  });

  it('publishable needs written permission, a reference and a source', () => {
    expect(isPublishable(permitted)).toBe(true);
    expect(isPublishable({ ...permitted, permission: { ...permitted.permission!, reference: ' ' } })).toBe(false);
    expect(isPublishable({ ...permitted, sources: [] })).toBe(false);
    expect(isPublishable({ ...permitted, permission: null })).toBe(false);
  });

  it('the company is named only when the customer agreed to be named', () => {
    expect(displayName(permitted)).toBe(permitted.descriptor);
    expect(displayName({ ...permitted, permission: { ...permitted.permission!, scope: 'named' } })).toBe('Acme Federal');
  });

  it('the placeholder holds no real figures (bracketed sample text only)', () => {
    const text = JSON.stringify(PLACEHOLDER_OUTCOME);
    expect(text).not.toMatch(/\$\d|\d{2,}/);
    for (const v of [PLACEHOLDER_OUTCOME.headline, PLACEHOLDER_OUTCOME.descriptor, PLACEHOLDER_OUTCOME.before, ...PLACEHOLDER_OUTCOME.found, ...PLACEHOLDER_OUTCOME.did]) {
      expect(v.startsWith('[')).toBe(true);
    }
  });
});

describe('OutcomeStory template', () => {
  const html = renderToStaticMarkup(createElement(OutcomeStory, { outcome: PLACEHOLDER_OUTCOME }));

  it('renders the four parts in order: Before, Found, Did, Where it stands', () => {
    const order = ['Before', 'What Mindy found', 'What they did', 'Where it stands'].map((h) => html.indexOf(`>${h}<`));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('has one h1 and shows the stage chip and sources', () => {
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toContain('Pursuing');
    expect(html).toContain('>Sources<');
  });

  it('the placeholder renders only on the design-fixture page, never under /customers', () => {
    const fixture = readFileSync(join(process.cwd(), 'src/app/design-fixtures/worked-outcome/page.tsx'), 'utf8');
    const route = readFileSync(join(process.cwd(), 'src/app/customers/outcomes/[slug]/page.tsx'), 'utf8');
    expect(fixture).toContain('PLACEHOLDER_OUTCOME');
    expect(route).not.toContain('PLACEHOLDER_OUTCOME');
    expect(route).toContain('dynamicParams = false');
  });
});
