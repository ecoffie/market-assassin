/**
 * Build-time Supabase public config for static pages under /content-generator/.
 *
 * Prerendered statically (`force-static`) so the public key and URL are filled in once at build
 * time from NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY instead of being hardcoded
 * across multiple HTML/JS files in public/content-generator/.
 */

export const dynamic = 'force-static';

export function buildContentGeneratorSupabaseConfigScript(
  env: Record<string, string | undefined> = process.env,
): string {
  const url = (env.NEXT_PUBLIC_SUPABASE_URL ?? '').trim();
  const key = (env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '').trim();
  return `window.__CONTENT_GENERATOR_SUPABASE__ = ${JSON.stringify({ url, key })};\n`;
}

export function GET() {
  return new Response(buildContentGeneratorSupabaseConfigScript(), {
    headers: {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': 'public, max-age=300, must-revalidate',
    },
  });
}
