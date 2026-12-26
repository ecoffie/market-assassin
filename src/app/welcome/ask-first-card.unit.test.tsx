// @vitest-environment jsdom
/**
 * /welcome's first card is the question (Eric, 2026-12-26). Renders the real page: the question is the first, primary
 * card and goes to Mindy chat; the Map card is still there, next; company setup is still there and optional. Clicking
 * the question leaves the sentence for the chat box. The post-signup resolver still sends a new account to /welcome.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import WelcomePage from './page';
import { ChoiceLink } from './choice-link';
import { ASK_FIRST_HREF, ASK_FIRST_QUESTION, CHAT_DRAFT_KEY } from '@/lib/welcome/ask-first';
import { resolvePostSignupDestination, WELCOME_PATH } from '@/lib/mindy/post-signup-destination';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function cards() {
  const html = renderToStaticMarkup(await WelcomePage({ searchParams: Promise.resolve({}) }));
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return [...doc.querySelectorAll('ul > li a')].map((a) => ({ href: a.getAttribute('href'), text: a.textContent || '' }));
}

beforeEach(() => { sessionStorage.clear(); localStorage.clear(); document.body.innerHTML = ''; });

describe('/welcome: the question is the first card', () => {
  it('first card: the question, to Mindy chat', async () => {
    const [first] = await cards();
    expect(first.href).toBe('/app?panel=chat');
    expect(first.text).toContain('What can I bid on right now?');
    expect(ASK_FIRST_HREF).toBe('/app?panel=chat');
  });

  it('the Map card is still there, next', async () => {
    const c = await cards();
    expect(c[1].href).toBe('/opportunity-map');
    expect(c[1].text).toContain('Open the Map');
  });

  it('company setup is still there and optional (a plain link, not a gate)', async () => {
    const c = await cards();
    expect(c.some((x) => x.href === '/welcome/company' && x.text.includes('Set up my company'))).toBe(true);
    expect(c).toHaveLength(4);
  });

  it('a new account with no other destination still arrives at /welcome, never /app', () => {
    expect(resolvePostSignupDestination({}).path).toBe(WELCOME_PATH);
    expect(resolvePostSignupDestination({ next: '/app?panel=chat' }).path).toBe(WELCOME_PATH);
  });
});

describe('choosing the question leaves the sentence for the chat box', () => {
  it('clicking stashes the draft; other cards do not', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(<>
        <ChoiceLink href={ASK_FIRST_HREF} choice="ask_mindy" draft={ASK_FIRST_QUESTION}>ask</ChoiceLink>
        <ChoiceLink href="/opportunity-map" choice="explore_map">map</ChoiceLink>
      </>);
    });
    const [ask, map] = [...host.querySelectorAll('a')];
    map.addEventListener('click', (e) => e.preventDefault());
    map.click();
    expect(sessionStorage.getItem(CHAT_DRAFT_KEY)).toBeNull();
    ask.addEventListener('click', (e) => e.preventDefault());
    ask.click();
    expect(sessionStorage.getItem(CHAT_DRAFT_KEY)).toBe('What can I bid on right now?');
    act(() => root.unmount());
  });
});
