/**
 * The Map page sends the signed-in owner's session on "Matched to my profile" requests (the API refuses
 * scope=profile without it), and shows a sign-in notice when refused. The helper is executed from the page source.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SRC = readFileSync(join(process.cwd(), 'src/app/opportunity-map/route.ts'), 'utf8');

function extract(name: string): string {
  const start = SRC.indexOf(`function ${name}(`);
  expect(start, `${name} is defined`).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = SRC.indexOf('{', start); i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}' && --depth === 0) return SRC.slice(start, i + 1);
  }
  throw new Error(`unterminated ${name}`);
}

type Init = { signal?: unknown; headers?: Record<string, string> } | undefined;
function helper(token: string | null): (url: string, init?: Init) => Init {
  const localStorage = { getItem: (k: string) => (k === 'mi_beta_auth_token' ? token : null) };
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  return new Function('localStorage', `${extract('_profileAuthInit')}; return _profileAuthInit;`)(localStorage);
}

describe('_profileAuthInit', () => {
  const PROFILE = '/api/app/opportunity-map?bbox=1,2,3,4&scope=profile&email=a%40b.test';
  const OPEN = '/api/app/opportunity-map?bbox=1,2,3,4&status=active';

  it('a scope=profile request carries the session token, keeping the abort signal', () => {
    const signal = { aborted: false };
    expect(helper('tok.sig')(PROFILE, { signal })).toEqual({ signal, headers: { 'x-mi-auth-token': 'tok.sig' } });
    expect(helper('tok.sig')(PROFILE)).toEqual({ headers: { 'x-mi-auth-token': 'tok.sig' } });
  });

  it('every other request is unchanged (no header, same init object)', () => {
    const init = { signal: { aborted: false } };
    expect(helper('tok.sig')(OPEN, init)).toBe(init);
    expect(helper('tok.sig')(OPEN)).toBeUndefined();
  });

  it('signed out: nothing to send, the request goes as before and the API answers "sign in"', () => {
    expect(helper(null)(PROFILE)).toBeUndefined();
  });
});

describe('wiring', () => {
  it('both Open requests (viewport round and the world-box prefetch) pass through _profileAuthInit', () => {
    expect(SRC).toContain('fetch(reqUrl,_profileAuthInit(reqUrl,ctrl?{signal:ctrl.signal}:undefined))');
    expect(SRC).toContain('(function(u){ return fetch(u,_profileAuthInit(u)); })(_buildOppUrl(h,WORLD_BOX))');
    expect(SRC).not.toMatch(/fetch\(reqUrl,ctrl\?/);
    expect(SRC).not.toMatch(/fetch\(_buildOppUrl\(h,WORLD_BOX\)\)/);
  });

  it('a sign-in refusal is carried to the round and shown, and the horizon still reads failed (never 0)', () => {
    expect(SRC).toContain('return {failed:true,signIn:!!(d&&d.signInRequired)};');
    expect(SRC).toContain('if(r.signIn)_profileSignInNotice();');
    expect(extract('_profileSignInNotice')).toContain('Sign in to see opportunities matched to your profile.');
  });
});

describe('the Open URL keeps scope=profile', () => {
  // Runs the exact page line that adds profile scope to the Open request.
  const LINE = SRC.split('\n').map((l) => l.trim()).find((l) => l.startsWith("if(FILT.scope==='profile'){"));
  function build(scope: string, email: string): string {
    expect(LINE, 'profile-scope line found').toBeTruthy();
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    return new Function('FILT', '_uemail', `var url='/api/app/opportunity-map?bbox=1,2,3,4'; ${LINE} return url;`)({ scope }, () => email);
  }

  it('signed out (no stored email): still sends scope=profile, so the API answers "sign in", not the whole market', () => {
    const u = build('profile', '');
    expect(u).toContain('&scope=profile');
    expect(u).not.toContain('email=');
  });

  it('signed in: sends scope=profile with the email', () => {
    expect(build('profile', 'a@b.test')).toContain('&scope=profile&email=a%40b.test');
  });

  it('"All opportunities": no profile scope', () => {
    expect(build('all', 'a@b.test')).not.toContain('scope=profile');
  });
});
