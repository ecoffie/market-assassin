import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildContentGeneratorSupabaseConfigScript, dynamic, GET } from './route';

const ROOT = join(__dirname, '..', '..', '..', '..', '..');
const CG_DIR = join(ROOT, 'public', 'content-generator');

const BROWSER_FILES = [
  'auth.html',
  'calendar.html',
  'index.html',
  'reset-password.html',
  'js/supabase-auth.js',
];

const HTML_CONSUMERS = [
  'auth.html',
  'calendar.html',
  'index.html',
  'reset-password.html',
  'library.html',
];

describe('/content-generator/js/supabase-config.js', () => {
  it('is statically generated at build time and emits valid JS for the new publishable key format', () => {
    expect(dynamic).toBe('force-static');
    const pubKey = 'sb_publishable_' + 'unit_test_0123456789abcdef';
    const script = buildContentGeneratorSupabaseConfigScript({
      NEXT_PUBLIC_SUPABASE_URL: ' https://example.supabase.co ',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: ` ${pubKey} `,
    });
    expect(script).toBe(
      `window.__CONTENT_GENERATOR_SUPABASE__ = {"url":"https://example.supabase.co","key":"${pubKey}"};\n`,
    );
  });

  it('emits empty strings safely when env vars are missing', () => {
    const script = buildContentGeneratorSupabaseConfigScript({});
    expect(script).toBe('window.__CONTENT_GENERATOR_SUPABASE__ = {"url":"","key":""};\n');
  });

  it('serves application/javascript with short revalidating cache headers', async () => {
    const res = GET();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/javascript; charset=utf-8');
    expect(res.headers.get('cache-control')).toContain('max-age=300');
    const body = await res.text();
    expect(body).toContain('window.__CONTENT_GENERATOR_SUPABASE__ =');
  });

  it('none of the public/content-generator browser files hardcode a Supabase API key', () => {
    for (const rel of BROWSER_FILES) {
      const content = readFileSync(join(CG_DIR, rel), 'utf8');
      expect(content, `${rel} must not contain a hardcoded JWT`).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\./);
      expect(content, `${rel} must not contain a hardcoded publishable key`).not.toMatch(/sb_publishable_[A-Za-z0-9_-]{10,}/);
      expect(content, `${rel} must not contain a hardcoded secret key`).not.toMatch(/sb_secret_[A-Za-z0-9_-]{10,}/);
      expect(content, `${rel} must read __CONTENT_GENERATOR_SUPABASE__`).toContain('__CONTENT_GENERATOR_SUPABASE__');
    }
  });

  it('every content-generator HTML page loads /content-generator/js/supabase-config.js before using it', () => {
    for (const rel of HTML_CONSUMERS) {
      const content = readFileSync(join(CG_DIR, rel), 'utf8');
      const configIdx = content.indexOf('/content-generator/js/supabase-config.js');
      expect(configIdx, `${rel} must include /content-generator/js/supabase-config.js`).toBeGreaterThan(-1);
      if (rel === 'library.html') {
        const authJsIdx = content.indexOf('/content-generator/js/supabase-auth.js');
        expect(configIdx).toBeLessThan(authJsIdx);
      } else {
        const refIdx = content.indexOf('__CONTENT_GENERATOR_SUPABASE__');
        expect(configIdx).toBeLessThan(refIdx);
      }
    }
  });
});
