/**
 * The content generator (public/content-generator/index.html) gates generation on /api/usage/check.
 * Since #3003 the /api/usage/* routes take identity from a verified session only, and this page never holds a
 * Supabase session (it signs out on load), so it must send the signed-in Mindy session token
 * (localStorage mi_beta_auth_token → x-mi-auth-token) on every usage call. The gate fails CLOSED: a 401 asks
 * the person to sign in to Mindy; a server or network failure never lets generation through. No call to the
 * nonexistent /api/usage/reset.
 *
 * The functions under test are extracted from the real page source and run with stubbed fetch / storage.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const PAGE = readFileSync(path.join(process.cwd(), 'public/content-generator/index.html'), 'utf8');

function extractFunction(src: string, name: string): string {
  const m = new RegExp(`(?:async\\s+)?function ${name}\\(`).exec(src);
  if (!m) throw new Error(`${name} not found in index.html`);
  let depth = 0;
  for (let i = src.indexOf('{', m.index); i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(m.index, i + 1);
  }
  throw new Error(`${name} is unterminated`);
}

type Call = { url: string; headers: Record<string, string> };
type Gate = { canGenerate: boolean; signInRequired?: boolean; message: string | null };
const TOKEN = 'signed-mindy-session-token';

function load(fetchResult: () => Promise<unknown>, storedToken: string | null = TOKEN) {
  const calls: Call[] = [];
  const fetchImpl = async (url: string, init: { headers?: Record<string, string> } = {}) => {
    calls.push({ url, headers: init.headers ?? {} });
    return fetchResult();
  };
  const localStorage = { getItem: (k: string) => (k === 'mi_beta_auth_token' ? storedToken : null) };
  const names = ['contentAiHeaders', 'usageHeaders', 'canGeneratePosts', 'recordPostGeneration', 'fetchUsageFromServer'];
  // Helpers absent from the page are skipped, so the same eval measures main's real behaviour (baseline).
  const present = (n: string) => new RegExp(`(?:async\\s+)?function ${n}\\(`).test(PAGE);
  const src = names.filter(present).map((n) => extractFunction(PAGE, n)).join('\n');
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const factory = new Function(
    'fetch', 'SupabaseAuth', 'console', 'localStorage',
    `let cachedUsage = { limit: 50 }; function updateUsageDisplay() {}\n${src}\nreturn { canGeneratePosts, recordPostGeneration, fetchUsageFromServer };`,
  );
  const fns = factory(fetchImpl, { getAuthHeaders: () => ({}) }, { error() {} }, localStorage) as {
    canGeneratePosts: (n: number) => Promise<Gate>;
    recordPostGeneration: (n: number) => Promise<void>;
    fetchUsageFromServer: () => Promise<void>;
  };
  return { ...fns, calls };
}
const respond = (status: number, body: unknown) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const OK = respond(200, { success: true, canGenerate: true, remaining: 10, limit: 50 });

describe('content generator sends the signed-in Mindy session on every usage call', () => {
  it('check, increment and GET /api/usage all carry x-mi-auth-token from mi_beta_auth_token', async () => {
    const page = load(OK);
    await page.canGeneratePosts(5);
    await page.recordPostGeneration(5);
    await page.fetchUsageFromServer();
    expect(page.calls.map((c) => c.url)).toEqual(['/api/usage/check', '/api/usage/increment', '/api/usage']);
    for (const c of page.calls) expect(c.headers['x-mi-auth-token']).toBe(TOKEN);
  });

  it('with no Mindy session token, generation is blocked with "Sign in to Mindy" and no request is sent', async () => {
    const page = load(OK, null);
    const r = await page.canGeneratePosts(5);
    expect(r).toMatchObject({ canGenerate: false, signInRequired: true });
    expect(r.message).toMatch(/sign in to mindy/i);
    expect(page.calls).toHaveLength(0);
  });
});

describe('content generator usage gate fails closed', () => {
  it('a 401 (not signed in to Mindy) blocks generation and asks the person to sign in to Mindy', async () => {
    const r = await load(respond(401, { error: 'Sign in required', auth_required: true })).canGeneratePosts(5);
    expect(r).toMatchObject({ canGenerate: false, signInRequired: true });
    expect(r.message).toMatch(/sign in to mindy/i);
  });

  it('the generate button sends a 401 to the Mindy sign-in link and comes back', () => {
    const at = PAGE.indexOf('await canGeneratePosts(numPosts)');
    const caller = PAGE.slice(at, at + 600);
    expect(caller).toContain('usageCheck.signInRequired');
    expect(caller).toContain('location.href = contentAiSignInUrl()');
  });

  it('a server error blocks generation (unknown usage is not "allowed")', async () => {
    const r = await load(respond(500, { error: 'boom' })).canGeneratePosts(5);
    expect(r.canGenerate).toBe(false);
    expect(r.signInRequired).toBeFalsy();
    expect(r.message).toBeTruthy();
  });

  it('a network failure blocks generation', async () => {
    const r = await load(async () => { throw new TypeError('Failed to fetch'); }).canGeneratePosts(5);
    expect(r.canGenerate).toBe(false);
    expect(r.message).toBeTruthy();
  });

  it('a 200 that is not a success body blocks generation', async () => {
    expect((await load(respond(200, { success: false })).canGeneratePosts(5)).canGenerate).toBe(false);
  });

  it('a successful check with quota left allows generation; with none left it blocks', async () => {
    expect((await load(OK).canGeneratePosts(5)).canGenerate).toBe(true);
    expect((await load(respond(200, { success: true, canGenerate: false, remaining: 0, limit: 50 })).canGeneratePosts(5)).canGenerate).toBe(false);
  });
});

describe('content generator has no dead reset call', () => {
  it('never calls /api/usage/reset (the route does not exist) and has no Reset button', () => {
    expect(PAGE).not.toContain('/api/usage/reset');
    expect(PAGE).not.toContain('resetUsageCounter');
  });
});

describe('content generator /api/generate calls carry the Mindy session (server enforces R1)', () => {
  const sites = (() => {
    const out: string[] = [];
    const re = /fetch\('\/api\/generate', \{/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(PAGE))) out.push(PAGE.slice(m.index, m.index + 1800));
    return out;
  })();

  it('both generate calls send usageHeaders() and no body userEmail', () => {
    expect(sites).toHaveLength(2);
    for (const s of sites) {
      const call = s.slice(0, s.indexOf('});') + 3);
      expect(call).toContain('headers: usageHeaders()');
      expect(call).not.toContain('userEmail');
    }
  });

  it('a 401 from /api/generate offers Mindy sign-in instead of a raw server error', () => {
    for (const s of sites) {
      const after = s.slice(s.indexOf('});') + 3, s.indexOf('});') + 260);
      expect(after).toContain('response.status === 401');
      expect(after).toContain('promptMindySignIn()');
    }
    expect(extractFunction(PAGE, 'promptMindySignIn')).toContain('location.href = contentAiSignInUrl()');
  });
});
