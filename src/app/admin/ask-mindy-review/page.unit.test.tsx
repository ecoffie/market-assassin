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

beforeEach(() => {
  posts = []; releasePost = null; postStatus = 200;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      await new Promise<void>((res) => { releasePost = res; });
      return { ok: postStatus === 200, status: postStatus, json: async () => (postStatus === 200 ? { success: true } : { message: 'nope' }) };
    }
    return { ok: true, status: 200, json: async () => ({ data: { items: [ITEM, ITEM2], eligible: 2, labelled: 0, complete: true, excluded: {} } }) };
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
