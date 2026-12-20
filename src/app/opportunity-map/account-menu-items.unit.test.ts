/**
 * The signed-in account menu is EXACTLY six items, in this order, then Sign out (owner, 2026-12-03;
 * Cancel plan added 2026-12-20 after trial users could not find how to cancel):
 *   App · Help Desk Ticket · Settings · Cancel plan · Free how-to course · Talk to the team · Sign out
 *
 * Every surface renders the same strings from account-menu.ts, so each is pinned here:
 *   - ACCOUNT_MENU_HTML: the server-rendered Map pages (favorites, saved, pursuits, vault, …) and /today
 *   - accountMenuHtml({ email }): the /app shell (src/app/app/page.tsx)
 *   - siteTopHtml(): the public site top bar (homepage, React PublicHeader) and the Opportunity Map itself
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ACCOUNT_MENU_CSS, ACCOUNT_MENU_HTML, ACCOUNT_MENU_ITEMS, ACCOUNT_MENU_JS, accountMenuHtml } from './account-menu';
import { siteTopHtml } from '@/lib/public-site/site-nav';
import { BOOK_CALL_URL } from '@/lib/mindy/book-call';

const EXPECTED = [
  { text: 'App', href: '/app', target: null, rel: null },
  { text: 'Help Desk Ticket', href: '/support', target: null, rel: null },
  { text: 'Settings', href: '/app?panel=settings', target: null, rel: null },
  { text: 'Cancel plan', href: '/account/cancel', target: null, rel: null },
  { text: 'Free how-to course', href: '/course', target: null, rel: null },
  { text: 'Talk to the team', href: 'https://calendly.com/admin-getmindy/mindy-support-call', target: '_blank', rel: 'noopener noreferrer' },
  { text: 'Sign out', href: null, target: null, rel: null },
];

function menuItems(html: string) {
  const d = new JSDOM(`<!doctype html><html><body>${html}</body></html>`).window.document;
  const menu = d.getElementById('mindyAcctMenu');
  expect(menu).not.toBeNull();
  return Array.from(menu!.querySelectorAll('[role="menuitem"]')).map((a) => ({
    text: (a.textContent || '').trim(),
    href: a.getAttribute('href'),
    target: a.getAttribute('target'),
    rel: a.getAttribute('rel'),
  }));
}

describe('account menu: exactly six items + Sign out', () => {
  for (const [surface, html] of [
    ['Map server pages + /today (ACCOUNT_MENU_HTML)', ACCOUNT_MENU_HTML],
    ['/app shell (accountMenuHtml({ email }))', accountMenuHtml({ email: 'pat@example.com', name: 'Pat Doe' })],
    ['public site top bar + Opportunity Map (siteTopHtml())', siteTopHtml()],
  ] as const) {
    it(`${surface}: items, order and hrefs`, () => {
      expect(menuItems(html)).toEqual(EXPECTED);
    });
  }

  it('the item list is the single source and reuses the shared support-call URL', () => {
    expect(ACCOUNT_MENU_ITEMS.map((i) => i.label)).toEqual(EXPECTED.slice(0, 6).map((e) => e.text));
    expect(ACCOUNT_MENU_ITEMS.find((i) => i.label === 'Talk to the team')?.href).toBe(BOOK_CALL_URL);
  });

  it('keeps the signed-in header (name + email) on /app', () => {
    const d = new JSDOM(accountMenuHtml({ email: 'pat@example.com', name: 'Pat Doe' })).window.document;
    expect(d.getElementById('mindyAcctNm')?.textContent).toBe('Pat Doe');
    expect(d.getElementById('mindyAcctEm')?.textContent).toBe('pat@example.com');
    expect(d.getElementById('mindyAcctHd')?.getAttribute('style')).toBe('display:block');
  });

  it('no item is hidden by default (none waits on a plan or probe to appear)', () => {
    for (const html of [ACCOUNT_MENU_HTML, accountMenuHtml({ email: 'pat@example.com' })]) {
      const d = new JSDOM(html).window.document;
      for (const a of Array.from(d.querySelectorAll('#mindyAcctMenu [role="menuitem"]'))) {
        expect(a.getAttribute('style') || '').not.toContain('display:none');
      }
    }
  });

  it('the /app page and the Map pages render this shared menu (call sites)', () => {
    const app = readFileSync(join(process.cwd(), 'src/app/app/page.tsx'), 'utf8');
    expect(app).toMatch(/html=\{accountMenuHtml\(\{ email \}\)\}/);
    const nav = readFileSync(join(process.cwd(), 'src/lib/public-site/site-nav.ts'), 'utf8');
    expect(nav).toContain('${ACCOUNT_MENU_HTML}');
  });
});

describe('account menu script with the six-item menu', () => {
  const FIRST_SCRIPT = ACCOUNT_MENU_JS.replace(/^<script>/, '').replace(/<\/script>[\s\S]*$/, '');
  const token = (p: Record<string, unknown>) => Buffer.from(JSON.stringify(p)).toString('base64url') + '.sig';

  async function mount(width = 390) {
    const dom = new JSDOM(
      `<!doctype html><html><head><style>${ACCOUNT_MENU_CSS}</style></head><body><header>${ACCOUNT_MENU_HTML}</header></body></html>`,
      { url: 'https://getmindy.ai/opportunity-map', runScripts: 'outside-only', pretendToBeVisual: true },
    );
    const w = dom.window as unknown as Window & typeof globalThis & { eval: (s: string) => unknown };
    Object.defineProperty(w, 'innerWidth', { value: width, configurable: true });
    w.localStorage.setItem('mi_beta_auth_token', token({ email: 'u@example.com', exp: Date.now() + 86_400_000 }));
    const fetch = vi.fn((url: string) => Promise.resolve({
      status: 200, ok: true,
      json: () => Promise.resolve(String(url).startsWith('/api/app/me') ? { email: 'u@example.com', name: 'U Ser', picture: null, plan: 'pro', credits: 5, proFeatures: true } : {}),
    }));
    (w as unknown as { fetch: unknown }).fetch = fetch;
    const errors: unknown[] = [];
    w.addEventListener('error', (e) => errors.push((e as ErrorEvent).error));
    w.eval(FIRST_SCRIPT);
    for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
    return { w, fetch, errors };
  }

  it('runs without errors, does not probe proposal drafts, and leaves the six items + Sign out', async () => {
    const { w, fetch, errors } = await mount();
    expect(errors).toEqual([]);
    expect(fetch.mock.calls.map((c) => String(c[0])).some((u) => u.includes('/api/app/proposal/drafts'))).toBe(false);
    const items = Array.from(w.document.querySelectorAll('#mindyAcctMenu [role="menuitem"]')).map((a) => (a.textContent || '').trim());
    expect(items).toEqual(EXPECTED.map((e) => e.text));
    for (const a of Array.from(w.document.querySelectorAll<HTMLElement>('#mindyAcctMenu [role="menuitem"]'))) {
      expect(a.style.display).not.toBe('none');
    }
  });

  it('opens on click; Sign out keeps its handler', async () => {
    const { w } = await mount();
    (w.document.getElementById('mindyAcctBtn') as HTMLButtonElement).click();
    expect(w.document.getElementById('mindyAcctMenu')!.classList.contains('open')).toBe(true);
    expect(typeof (w.document.getElementById('mindyAcctOut') as HTMLAnchorElement).onclick).toBe('function');
  });

  it('phone (390px): the dropdown is a fixed 238px wide and labels never force a wider row', () => {
    // jsdom has no layout, so pin the CSS that makes it fit: a fixed width well under 390 - 2*16px,
    // and the menu rows are flex (no white-space:nowrap), so the longest label wraps instead of overflowing.
    expect(ACCOUNT_MENU_CSS).toContain('.mindy-acct-menu{position:absolute;top:calc(100% + 8px);right:0;width:238px;');
    expect(238).toBeLessThanOrEqual(390 - 32);
    const rowRule = ACCOUNT_MENU_CSS.match(/\.mindy-acct-menu a\{[^}]*\}/)?.[0] || '';
    expect(rowRule).not.toContain('nowrap');
    const longest = Math.max(...ACCOUNT_MENU_ITEMS.map((i) => i.label.length));
    expect(longest).toBeLessThanOrEqual(20); // ~13.5px Inter, 17px icon + gaps: fits in 238px on one line
  });
});
