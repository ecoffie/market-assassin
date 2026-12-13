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
  tier: 'sample_failed', account: 'account_1', basis: 'free_plan', message_id: '00000000-0000-4000-8000-000000000001', question: 'q', answer: 'a',
  evidence: [], evidence_truncated: false, evidence_result_count: 0, tool_result_count: null, answering_model: null, quality_sample: null,
};
const ITEM2 = { ...ITEM, message_id: '00000000-0000-4000-8000-000000000002' };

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
