import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CHAT_DRAFT_KEY, SIGNUP_LANDING_PATH, firstQuestion, landOnFirstQuestion, stashChatDraft, takeChatDraft,
} from './signup-landing';

function memStorage(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => { m.set(k, v); },
    removeItem: (k: string) => { m.delete(k); },
    dump: () => Object.fromEntries(m),
  };
}

const ROOT = process.cwd();
const ONBOARDING = readFileSync(join(ROOT, 'src/app/app/onboarding/page.tsx'), 'utf8');

describe('firstQuestion — built from the NAICS just saved', () => {
  it('one code', () => expect(firstQuestion(['541512'])).toBe('What can I bid on right now under NAICS 541512?'));
  it('three codes', () => expect(firstQuestion(['541512', '541519', '518210'])).toBe('What can I bid on right now under NAICS 541512, 541519 and 518210?'));
  it('more than three: names three, counts the rest', () =>
    expect(firstQuestion(['541512', '541519', '518210', '541611', '541330'])).toBe('What can I bid on right now under NAICS 541512, 541519 and 518210 (and 2 more of my codes)?'));
  it('drops malformed and duplicate codes', () => expect(firstQuestion(['541512', ' 541512 ', 'abc', '', null, '5'])).toBe('What can I bid on right now under NAICS 541512?'));
  it('no usable code: the plain question, never an empty box', () => {
    expect(firstQuestion([])).toBe('What can I bid on right now?');
    expect(firstQuestion(null)).toBe('What can I bid on right now?');
  });
});

describe('landOnFirstQuestion — the default exit of both completion paths', () => {
  it('no next: lands on Mindy chat and leaves the question as a draft', () => {
    const s = memStorage();
    expect(landOnFirstQuestion(null, ['541512'], s)).toBe('/app?panel=chat');
    expect(SIGNUP_LANDING_PATH).toBe('/app?panel=chat');
    expect(s.dump()).toEqual({ [CHAT_DRAFT_KEY]: 'What can I bid on right now under NAICS 541512?' });
  });
  it('an explicit safe next wins, and no draft is left behind', () => {
    const s = memStorage();
    expect(landOnFirstQuestion('/opportunity-map/pursuits', ['541512'], s)).toBe('/opportunity-map/pursuits');
    expect(s.dump()).toEqual({});
  });
  it('an unsafe next falls back to the chat landing', () => {
    const s = memStorage();
    expect(landOnFirstQuestion('https://evil.example/x', ['541512'], s)).toBe('/app?panel=chat');
    expect(s.dump()[CHAT_DRAFT_KEY]).toBe('What can I bid on right now under NAICS 541512?');
  });
  it('storage unavailable: still lands on chat (the box is simply empty)', () => {
    const throwing = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); }, removeItem: () => { throw new Error('x'); } };
    expect(landOnFirstQuestion(null, ['541512'], throwing)).toBe('/app?panel=chat');
    expect(landOnFirstQuestion(null, ['541512'], null)).toBe('/app?panel=chat');
  });
});

describe('the draft is read once', () => {
  it('take returns it and removes it', () => {
    const s = memStorage();
    stashChatDraft(s, 'What can I bid on right now?');
    expect(takeChatDraft(s)).toBe('What can I bid on right now?');
    expect(takeChatDraft(s)).toBeNull();
  });
  it('blank drafts are never stored', () => {
    const s = memStorage();
    stashChatDraft(s, '   ');
    expect(s.dump()).toEqual({});
  });
});

describe('both onboarding completion paths use it', () => {
  it('the auto and manual exits call landOnFirstQuestion with the NAICS they just saved', () => {
    expect(ONBOARDING).toContain("setFinishTo(landOnFirstQuestion(rawNext, autoProfile.naics || [], sessionStore()));");
    expect(ONBOARDING).toContain("setFinishTo(landOnFirstQuestion(new URLSearchParams(window.location.search).get('next'), allNaicsCodes || [], sessionStore()));");
  });
  it('no completion path defaults to the homepage any more', () => {
    expect(ONBOARDING).not.toContain('`${MAPS_HOME_PATH}?onboarded=1`');
  });
});

describe('billing is untouched', () => {
  it('the landing module reads no plan, price or trial setting', () => {
    const src = readFileSync(join(ROOT, 'src/lib/onboarding/signup-landing.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(src).not.toMatch(/stripe|price|trial|plan|billing|checkout/i);
  });
});
