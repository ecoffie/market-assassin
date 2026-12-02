/**
 * An owner decision writes the check, then must rerun the trusted gate.
 * The issue comment is a record. A non-201 from that comment, after the check
 * exists, must not become a 502. Workflow dispatch answers 204 with an empty body.
 */
import { generateKeyPairSync } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { recordOwnerDecision } from './github-app';

const HEAD = 'a'.repeat(40);

function key(): void {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  process.env.GH_APP_ID = '12345';
  process.env.GH_APP_INSTALLATION_ID = '99';
  process.env.GH_APP_PRIVATE_KEY = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
}

function stub(commentStatus: number, dispatchStatus: number) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
    const href = String(url);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url: href, method: init?.method ?? 'GET', body });
    if (href.includes('/access_tokens')) return new Response(JSON.stringify({ token: 'ghs_test' }), { status: 201 });
    if (href.endsWith('/check-runs')) return new Response(JSON.stringify({ id: 42 }), { status: 201 });
    if (href.includes('/dispatches')) return new Response(null, { status: dispatchStatus });
    if (href.includes('/comments')) return new Response(JSON.stringify({ message: 'no' }), { status: commentStatus });
    return new Response('missing', { status: 404 });
  });
  return calls;
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('recordOwnerDecision reruns the trusted gate', () => {
  it('a forbidden issue comment after the check run does not fail the decision', async () => {
    key();
    const calls = stub(403, 204);
    const approved = await recordOwnerDecision({ pr: 2890, headSha: HEAD, decision: 'approve' });
    expect(approved.ok).toBe(true);
    if (approved.ok) expect(approved.checkId).toBe(42);
    const dispatch = calls.find((c) => c.url.includes('/actions/workflows/merge-gate.yml/dispatches'));
    expect(dispatch?.method).toBe('POST');
    expect(dispatch?.body).toEqual({ ref: 'main', inputs: { pr: '2890' } });
    const declined = await recordOwnerDecision({ pr: 2890, headSha: HEAD, decision: 'decline', note: 'not this head' });
    expect(declined.ok).toBe(true);
    expect(calls.filter((c) => c.url.includes('/dispatches'))).toHaveLength(2);
  });

  it('a dispatch that is not accepted still fails after the check exists', async () => {
    key();
    stub(201, 403);
    const result = await recordOwnerDecision({ pr: 11, headSha: HEAD, decision: 'approve' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/dispatch/);
  });
});
