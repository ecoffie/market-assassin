// @vitest-environment jsdom
/**
 * /mcp "What you can ask" is read by visitors who are not engineers. The card copy and the
 * section lines must be plain words: no internal tool names in the description, no team
 * shorthand (FIND, horizons, SAM/Open-only, p25/p50/p75, BD, headless/CI). Tool names may
 * appear only in the small secondary "Tools it uses" line. Credit prices are untouched.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EXAMPLES, exampleCost } from './catalog-ui';

vi.mock('@/components/public-site/MemberProof', () => ({ default: () => null }));
vi.mock('@/components/app/authHeaders', () => ({ getMIApiHeaders: () => ({}), hasMIAuth: () => false }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Unmount every root a test mounted, so no React work or timer runs after jsdom is torn down
// ("window is not defined" as an unhandled error under parallel load).
const mounted: Root[] = [];
const track = (r: Root) => { mounted.push(r); return r; };
afterEach(async () => {
  const roots = mounted.splice(0);
  await act(async () => { for (const r of roots) r.unmount(); });
  document.body.innerHTML = '';
});

const JARGON = /\bFIND\b|horizons?|Opportunity Map|SAM\/Open|Open-only|\bp(25|50|75)\b|\bintel\b|\bBD\b|headless|\bCI\b|Opportunity says|_[a-z]/;

const TOOLS = [
  { name: 'find_opportunities', description: '', credits: 10 },
  { name: 'understand_customer', description: '', credits: 8 },
  { name: 'search_sam_opportunities', description: '', credits: 3 },
  { name: 'get_pricing_intel', description: '', credits: 5 },
  { name: 'get_solicitation_incumbent', description: '', credits: 20 },
  { name: 'get_contractor_profile', description: '', credits: 4 },
  { name: 'find_capable_contractors', description: '', credits: 25 },
];

beforeEach(() => {
  globalThis.fetch = vi.fn(async (url: string) => {
    if (url === '/api/mcp/catalog') {
      return { ok: true, status: 200, json: async () => ({ success: true, tools: TOOLS, packages: [], subscriptionPlans: [], signupCredits: 100, proMonthlyCredits: 1500 }) };
    }
    return { ok: false, status: 401, json: async () => ({}) };
  }) as unknown as typeof fetch;
});

describe('EXAMPLES copy', () => {
  it('describes every recipe in plain words', () => {
    for (const ex of EXAMPLES) {
      expect(ex.desc, ex.title).not.toMatch(JARGON);
      expect(ex.title, ex.title).not.toMatch(JARGON);
    }
  });
});

describe('/mcp console "What you can ask" (call site)', () => {
  it('renders plain copy, keeps tool names secondary, and keeps credit prices', async () => {
    const { default: McpConsole } = await import('./mcp-console');
    const el = document.createElement('div');
    document.body.appendChild(el);
    await act(async () => { track(createRoot(el)).render(<McpConsole />); });
    await act(async () => {});
    await act(async () => {});

    const h2 = [...el.querySelectorAll('h2')].find((h) => h.textContent === 'What you can ask');
    expect(h2).toBeTruthy();
    const section = h2!.closest('section')!;
    const text = el.textContent || '';
    expect(text).not.toMatch(/Chain a few|real BD task/);
    expect(text).not.toMatch(/headless|\bin CI\b/);
    expect(text).toContain('Get a key in');

    const cards = [...section.querySelectorAll('div.rounded-3xl')];
    expect(cards.length).toBe(EXAMPLES.length);
    cards.forEach((card, i) => {
      const ex = EXAMPLES[i];
      // Visible copy outside the secondary tools line carries no tool names or shorthand.
      const clone = card.cloneNode(true) as HTMLElement;
      clone.querySelector('[data-tools-line]')?.remove();
      expect(clone.textContent, ex.title).not.toMatch(JARGON);
      expect(clone.textContent).toContain(`${exampleCost(TOOLS, ex.tools)} credits`);
      const line = card.querySelector('[data-tools-line]') as HTMLElement;
      expect(line?.textContent).toContain('Tools it uses');
      expect(line.className).toContain('text-[11px]');
    });
  });
});
