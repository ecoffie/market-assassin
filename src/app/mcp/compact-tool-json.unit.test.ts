/**
 * Customer MCP endpoints send tool results as COMPACT JSON (Ask Mindy Backend Spec, result size limits).
 * Pretty-printing (2-space indent) added ~27% to every tool response — measured on find_opportunities at
 * 25 rows per horizon: 126,497 → 92,098 characters, same data and keys. The stdio dev server is not a
 * customer surface and is not covered here.
 */
import { NextRequest } from 'next/server';
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

process.env.MCP_OAUTH_SIGNING_SECRET = 'test-signing-secret-compact-json';
process.env.MCP_OAUTH_ENABLED = 'true';

const runMeteredTool = vi.fn();
vi.mock('@/lib/mcp/metered', () => ({ runMeteredTool: (...a: unknown[]) => runMeteredTool(...a) }));
vi.mock('@/lib/mcp/credits', () => ({ grantSignupCreditsIfFirst: vi.fn(async () => 0) }));
vi.mock('@/lib/mcp/autorecharge', () => ({
  maybeAutoRecharge: vi.fn(async () => ({ charged: false })),
  AUTORECHARGE_SIGNAL_FLOOR: 20,
}));
vi.mock('@/lib/mcp/api-keys', () => ({ verifyApiKey: vi.fn(async () => null) }));
vi.mock('next/server', async (orig) => ({
  ...(await orig<typeof import('next/server')>()),
  after: (fn: () => unknown) => { void fn(); },
}));

const { POST: claudePost } = await import('./[transport]/route');
const { POST: chatgptPost } = await import('../chatgpt/mcp/route');
const { issueAccessToken, OAUTH_RESOURCE_CHATGPT } = await import('@/lib/mcp/oauth/tokens');

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

function rpc(url: string, body: unknown, auth: string): NextRequest {
  return new NextRequest(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18',
      authorization: `Bearer ${auth}`,
    },
    body: JSON.stringify(body),
  });
}

async function rpcResult(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  const data = text.trim().startsWith('{')
    ? text
    : text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).pop() ?? '';
  return JSON.parse(data) as Record<string, unknown>;
}

beforeEach(() => vi.clearAllMocks());

describe('customer MCP endpoints serialize tool results compactly', () => {
  it.each(['src/app/mcp/[transport]/route.ts', 'src/app/chatgpt/mcp/route.ts'])('%s has no pretty-printed tool result', (p) => {
    const src = read(p);
    expect(src).not.toMatch(/text:\s*JSON\.stringify\([^)]*,\s*null,\s*2\)/);
    expect(src).toMatch(/text:\s*JSON\.stringify\((result|projected)\)/);
  });

  it('compact JSON carries exactly the same data', () => {
    const sample = { horizons: { open_now: { items: [{ title: 'X', notice_id: 'n1', set_aside: null }] } }, _meta: { grounded: true } };
    expect(JSON.parse(JSON.stringify(sample))).toEqual(JSON.parse(JSON.stringify(sample, null, 2)));
    expect(JSON.stringify(sample).length).toBeLessThan(JSON.stringify(sample, null, 2).length);
  });

  it('/mcp returns compact JSON equal to pretty JSON minus whitespace, preserves credit footer and structuredContent', async () => {
    const payload = {
      grants: [{ title: 'Clean Water Grant', agency: 'EPA', amount: 500000 }],
      _meta: { grounded: true, degraded: false },
    };
    runMeteredTool.mockResolvedValue({
      ok: true,
      result: payload,
      creditsCharged: 5,
      balance: 12,
      needsRecharge: false,
    });
    const token = issueAccessToken('buyer@example.com', 'mcpc_claude').token;
    const res = await claudePost(
      rpc('https://mcp.getmindy.ai/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_grants', arguments: { keyword: 'water' } } }, token),
    );
    expect(res.status).toBe(200);
    const body = await rpcResult(res);
    const result = body.result as { content: { type: string; text: string }[]; structuredContent: Record<string, unknown> };

    expect(result.content).toHaveLength(2);
    const rawText = result.content[0].text;
    const prettyText = JSON.stringify(payload, null, 2);
    expect(rawText).toBe(JSON.stringify(payload));
    expect(rawText).not.toContain('\n  ');
    expect(rawText.length).toBeLessThan(prettyText.length);
    expect(JSON.parse(rawText)).toEqual(JSON.parse(prettyText));

    expect(result.content[1].text).toBe('⚠️ Mindy credits: 12 left · this call used 5 credits — running low. Top up → getmindy.ai/mcp');
    expect(result.structuredContent).toEqual({
      ...payload,
      _meta: { ...payload._meta, credits: { charged: 5, remaining: 12 } },
    });
  });

  it('/chatgpt/mcp returns compact JSON equal to pretty JSON minus whitespace and preserves structuredContent', async () => {
    const payload = {
      grants: [{ title: 'Clean Water Grant', agency: 'EPA', amount: 500000 }],
      _meta: { grounded: true, degraded: false },
    };
    runMeteredTool.mockResolvedValue({
      ok: true,
      result: payload,
      creditsCharged: 5,
      balance: 50,
      needsRecharge: false,
    });
    const token = issueAccessToken('buyer@example.com', 'mcpc_chatgpt', 'mcp', OAUTH_RESOURCE_CHATGPT).token;
    const res = await chatgptPost(
      rpc('https://mcp.getmindy.ai/chatgpt/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'search_grants', arguments: { keyword: 'water' } } }, token),
    );
    expect(res.status).toBe(200);
    const body = await rpcResult(res);
    const result = body.result as { content: { type: string; text: string }[]; structuredContent: Record<string, unknown> };

    expect(result.content).toHaveLength(1);
    const rawText = result.content[0].text;
    const prettyText = JSON.stringify(result.structuredContent, null, 2);
    expect(rawText).toBe(JSON.stringify(result.structuredContent));
    expect(rawText).not.toContain('\n  ');
    expect(rawText.length).toBeLessThan(prettyText.length);
    expect(JSON.parse(rawText)).toEqual(JSON.parse(prettyText));
    expect(JSON.parse(rawText)).toEqual(result.structuredContent);
  });
});
