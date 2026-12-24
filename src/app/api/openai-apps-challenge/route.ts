/**
 * OpenAI plugin domain verification: https://mcp.getmindy.ai/.well-known/openai-apps-challenge
 * (via a next.config rewrite).
 *
 * The submission portal issues a token and fetches this URL expecting that exact token as
 * plain text, not JSON. The token lives in OPENAI_APPS_CHALLENGE; unset means 404, so
 * nothing is published until the portal has issued one.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET() {
  const token = process.env.OPENAI_APPS_CHALLENGE?.trim();
  if (!token) return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  return new Response(token, {
    status: 200,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
