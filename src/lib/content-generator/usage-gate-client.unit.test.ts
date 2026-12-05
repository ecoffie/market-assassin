/**
 * The content generator (public/content-generator/index.html) gates generation on /api/usage/check.
 * Since #3003 that route answers 401 without a verified session. The client must fail CLOSED: a 401, a
 * server error or a network failure never lets generation through (it used to return canGenerate: true).
 * It must also not call /api/usage/reset, which does not exist.
 *
 * The function under test is extracted from the real page source and run against stubbed fetch responses.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const PAGE = readFileSync(path.join(process.cwd(), 'public/content-generator/index.html'), 'utf8');

function extractFunction(src: string, name: string): string {
  const start = src.indexOf(`async function ${name}(`);
  if (start < 0) throw new Error(`${name} not found in index.html`);
  let depth = 0;
  for (let i = src.indexOf('{', start); i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error(`${name} is unterminated`);
}

type Gate = { canGenerate: boolean; message: string | null };
function gateWith(fetchImpl: () => Promise<unknown>): (n: number) => Promise<Gate> {
  const src = extractFunction(PAGE, 'canGeneratePosts');
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const factory = new Function('fetch', 'SupabaseAuth', 'console', `let cachedUsage = {};\n${src}\nreturn canGeneratePosts;`);
  return factory(fetchImpl, { getAuthHeaders: () => ({ Authorization: 'Bearer t' }) }, { error() {} }) as (n: number) => Promise<Gate>;
}
const respond = (status: number, body: unknown) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });

describe('content generator usage gate fails closed', () => {
  it('a 401 (no verified session) blocks generation and asks the person to sign in', async () => {
    const r = await gateWith(respond(401, { error: 'Sign in required', auth_required: true }))(5);
    expect(r.canGenerate).toBe(false);
    expect(r.message).toMatch(/sign in/i);
  });

  it('a server error blocks generation (unknown usage is not "allowed")', async () => {
    const r = await gateWith(respond(500, { error: 'boom' }))(5);
    expect(r.canGenerate).toBe(false);
    expect(r.message).toBeTruthy();
  });

  it('a network failure blocks generation', async () => {
    const r = await gateWith(async () => { throw new TypeError('Failed to fetch'); })(5);
    expect(r.canGenerate).toBe(false);
    expect(r.message).toBeTruthy();
  });

  it('a 200 that is not a success body blocks generation', async () => {
    const r = await gateWith(respond(200, { success: false }))(5);
    expect(r.canGenerate).toBe(false);
  });

  it('a successful check with quota left allows generation', async () => {
    const r = await gateWith(respond(200, { success: true, canGenerate: true, remaining: 10, limit: 50 }))(5);
    expect(r.canGenerate).toBe(true);
  });

  it('a successful check with no quota left blocks generation', async () => {
    const r = await gateWith(respond(200, { success: true, canGenerate: false, remaining: 0, limit: 50 }))(5);
    expect(r.canGenerate).toBe(false);
  });
});

describe('content generator has no dead reset call', () => {
  it('never calls /api/usage/reset (the route does not exist) and has no Reset button', () => {
    expect(PAGE).not.toContain('/api/usage/reset');
    expect(PAGE).not.toContain('resetUsageCounter');
  });
});
