// @vitest-environment jsdom
/**
 * save() is guarded by a synchronous ref: two Enter presses in the same tick (before React flushes `saving`) POST once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/lib/supabase/client', () => ({
  getSupabase: () => ({ auth: { getSession: async () => ({ data: { session: { access_token: 'jwt' } } }) } }),
}));

import AskMindyReviewPage from './page';

const ITEM = {
  tier: 'sample_failed', account: 'account_1', basis: 'free_plan', message_id: '00000000-0000-4000-8000-000000000001', question: 'question one', answer: 'a',
  evidence: [], evidence_truncated: false, evidence_result_count: 0, tool_result_count: null, answering_model: null, quality_sample: null,
};
const ITEM2 = { ...ITEM, message_id: '00000000-0000-4000-8000-000000000002', question: 'question two' };
const ITEM3 = { ...ITEM, message_id: '00000000-0000-4000-8000-000000000003', question: 'question three' };

let root: Root;
let host: HTMLDivElement;
let posts: unknown[];
let releasePost: (() => void) | null;
let postStatus: number;
let postBody: unknown;
let queueResponse: { ok: boolean; status: number; body: unknown };

beforeEach(() => {
  posts = []; releasePost = null; postStatus = 200; postBody = null;
  queueResponse = { ok: true, status: 200, body: { data: { items: [ITEM, ITEM2], eligible: 2, labelled: 0, complete: true, excluded: {} } } };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      await new Promise<void>((res) => { releasePost = res; });
      return { ok: postStatus === 200, status: postStatus, json: async () => (postBody ?? (postStatus === 200 ? { success: true } : { message: 'nope' })) };
    }
    return { ok: queueResponse.ok, status: queueResponse.status, json: async () => queueResponse.body };
  }));
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const key = (k: string) => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
const flush = async () => { for (let i = 0; i < 5; i++) await act(async () => { await Promise.resolve(); }); };

async function ready() {
  await act(async () => { root.render(<AskMindyReviewPage />); });
  await flush();
  await act(async () => { key('p'); });
}

describe('review page save()', () => {
  it('two Enter presses in the same tick send ONE label write', async () => {
    await ready();
    await act(async () => { key('Enter'); key('Enter'); key('Enter'); });
    await flush();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ message_id: ITEM.message_id, verdict: 'pass' });
    await act(async () => { releasePost?.(); });
    await flush();
    expect(host.textContent).toContain('Saved.');
  });

  it('a double click on Save, or Enter plus a click, in the same tick also sends ONE label write', async () => {
    await ready();
    const save = [...host.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Save')) as HTMLButtonElement;
    await act(async () => { save.click(); save.click(); key('Enter'); });
    await flush();
    expect(posts).toHaveLength(1);
    expect(save.disabled).toBe(true);
    await act(async () => { releasePost?.(); });
    await flush();
  });

  it('after the write settles, the guard is released and the next item can be saved', async () => {
    await ready();
    await act(async () => { key('Enter'); });
    await flush();
    await act(async () => { releasePost?.(); });
    await flush();
    await act(async () => { key('p'); });
    await act(async () => { key('Enter'); });
    await flush();
    expect(posts).toHaveLength(2);
    expect(posts[1]).toMatchObject({ message_id: ITEM2.message_id });
    await act(async () => { releasePost?.(); });
    await flush();
  });

  it('a failed write releases the guard so the reviewer can retry', async () => {
    postStatus = 500;
    await ready();
    await act(async () => { key('Enter'); });
    await flush();
    await act(async () => { releasePost?.(); });
    await flush();
    expect(host.textContent).toContain('Not saved: nope');
    await act(async () => { key('Enter'); });
    await flush();
    expect(posts).toHaveLength(2);
    await act(async () => { releasePost?.(); });
    await flush();
  });
});

describe('review page messages', () => {
  const TOO_MANY = { success: false, message: 'Too many requests, try again shortly.', error: 'Too many requests, try again shortly.' };

  it('a 429 on the queue shows "Too many requests, try again shortly." not "HTTP 429"', async () => {
    queueResponse = { ok: false, status: 429, body: TOO_MANY };
    await act(async () => { root.render(<AskMindyReviewPage />); });
    await flush();
    expect(host.textContent).toContain('Too many requests, try again shortly.');
    expect(host.textContent).not.toContain('HTTP 429');
  });

  it('a 429 with the rate limiter\'s old { error } body, or no body at all, is still readable', async () => {
    queueResponse = { ok: false, status: 429, body: { error: 'Too many requests. Please try again later.' } };
    await act(async () => { root.render(<AskMindyReviewPage />); });
    await flush();
    expect(host.textContent).toContain('Too many requests, try again shortly.');
    expect(host.textContent).not.toContain('HTTP 429');
  });

  it('a 429 on save shows the same message and the item stays', async () => {
    postStatus = 429; postBody = TOO_MANY;
    await ready();
    await act(async () => { key('Enter'); });
    await flush();
    await act(async () => { releasePost?.(); });
    await flush();
    expect(host.textContent).toContain('Not saved: Too many requests, try again shortly.');
    expect(host.textContent).not.toContain('HTTP 429');
    expect(host.textContent).toContain('showing 1 of 2');
  });

  it('Skip clears a stale "Not saved" message, by key and by button', async () => {
    postStatus = 500;
    await ready();
    await act(async () => { key('Enter'); });
    await flush();
    await act(async () => { releasePost?.(); });
    await flush();
    expect(host.textContent).toContain('Not saved: nope');
    await act(async () => { key('s'); });
    expect(host.textContent).not.toContain('Not saved');
    expect(host.textContent).toContain('showing 2 of 2');

    postStatus = 500;
    await act(async () => { key('p'); });
    await act(async () => { key('Enter'); });
    await flush();
    await act(async () => { releasePost?.(); });
    await flush();
    expect(host.textContent).toContain('Not saved: nope');
    const skip = [...host.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Skip')) as HTMLButtonElement;
    await act(async () => { skip.click(); });
    expect(host.textContent).not.toContain('Not saved');
  });
});

describe('review page: the form belongs to one answer', () => {
  const setNote = async (text: string) => {
    const ta = host.querySelector('textarea') as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => { setter.call(ta, text); ta.dispatchEvent(new Event('input', { bubbles: true })); });
  };
  const button = (prefix: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.startsWith(prefix)) as HTMLButtonElement;
  const pressed = () => [...host.querySelectorAll('button[aria-pressed="true"]')].map((b) => b.textContent);

  it('Reload replaces the queue and drops a half-filled form: nothing from answer two can be saved against the new first answer', async () => {
    await ready();
    await act(async () => { key('s'); }); // now on answer two
    await act(async () => { key('f'); key('3'); });
    await setNote('half-written note for answer two');
    expect(host.textContent).toContain('question two');
    expect(pressed()).toHaveLength(1);

    queueResponse = { ok: true, status: 200, body: { data: { items: [ITEM3, ITEM2], eligible: 2, labelled: 0, complete: true, excluded: {} } } };
    await act(async () => { button('Reload').click(); });
    await flush();

    expect(host.textContent).toContain('question three');
    expect(pressed()).toEqual([]);
    expect((host.querySelector('textarea') as HTMLTextAreaElement).value).toBe('');
    expect(button('Save').disabled).toBe(true);
    await act(async () => { key('Enter'); });
    await flush();
    expect(posts).toHaveLength(0); // no verdict carried over, so nothing is written
  });

  it('a reload that returns the same first answer also starts blank, and a fresh assessment saves against it only', async () => {
    await ready();
    await act(async () => { key('s'); });
    await act(async () => { key('f'); key('2'); });
    await act(async () => { button('Reload').click(); });
    await flush();
    expect(host.textContent).toContain('showing 1 of 2');
    expect(pressed()).toEqual([]);
    await act(async () => { key('Enter'); });
    expect(posts).toHaveLength(0);
    await act(async () => { key('p'); });
    await act(async () => { key('Enter'); });
    await flush();
    expect(posts).toEqual([expect.objectContaining({ message_id: ITEM.message_id, verdict: 'pass', free_text_reason: null })]);
    await act(async () => { releasePost?.(); });
    await flush();
  });

  it('the form never follows the reviewer to the next answer (skip, then save)', async () => {
    await ready();
    await act(async () => { key('f'); key('3'); });
    await act(async () => { key('s'); });
    expect(pressed()).toEqual([]);
    await act(async () => { key('Enter'); });
    expect(posts).toHaveLength(0);
  });
});

describe('review page: no navigation while a save is pending', () => {
  const button = (prefix: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.startsWith(prefix)) as HTMLButtonElement;

  it('Skip, the s shortcut and Reload do nothing until the write settles, then exactly one advance happens', async () => {
    await ready(); // answer one, verdict pass
    await act(async () => { key('Enter'); });
    await flush();
    expect(posts).toHaveLength(1);
    expect(button('Skip').disabled).toBe(true);
    expect(button('Reload').disabled).toBe(true);

    await act(async () => { key('s'); key('s'); button('Skip').click(); button('Reload').click(); });
    await flush();
    expect(host.textContent).toContain('showing 1 of 2'); // still on the answer being saved
    expect(host.textContent).toContain('question one');
    expect(posts).toHaveLength(1);
    const queueFetches = (fetch as unknown as { mock: { calls: [string, RequestInit?][] } }).mock.calls.filter(([, init]) => init?.method !== 'POST');
    expect(queueFetches).toHaveLength(1); // only the initial load: Reload did not refetch

    await act(async () => { releasePost?.(); });
    await flush();
    expect(host.textContent).toContain('Saved.');
    expect(host.textContent).toContain('showing 2 of 2'); // advanced once: answer two is shown, not skipped
    expect(host.textContent).toContain('question two');
    expect(button('Skip').disabled).toBe(false);
    expect(button('Reload').disabled).toBe(false);
  });

  it('answer two keeps a started assessment when the save of answer one settles', async () => {
    await ready();
    await act(async () => { key('Enter'); });
    await flush();
    await act(async () => { key('s'); }); // blocked
    await act(async () => { releasePost?.(); });
    await flush();
    await act(async () => { key('f'); key('3'); }); // started on answer two
    expect(host.textContent).toContain('question two');
    expect([...host.querySelectorAll('button[aria-pressed="true"]')]).toHaveLength(1);
  });

  it('a failed save re-enables Skip so the reviewer is never stuck', async () => {
    postStatus = 500;
    await ready();
    await act(async () => { key('Enter'); });
    await flush();
    expect(button('Skip').disabled).toBe(true);
    await act(async () => { releasePost?.(); });
    await flush();
    expect(button('Skip').disabled).toBe(false);
    await act(async () => { key('s'); });
    expect(host.textContent).toContain('showing 2 of 2');
  });
});
