import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { fakeDb } from '@/lib/mcp/fake-postgrest.test-helper';

/** The customer-facing MCP Usage/Activity panels show MCP calls only. */
let db: ReturnType<typeof fakeDb>;
vi.mock('@/lib/supabase/server-clients', () => ({ getWriteClient: () => db }));
vi.mock('@/lib/mcp/session-identity', () => ({ resolveMcpEmail: async () => 'u@example.com' }));
let account: Record<string, unknown> = { personalBalance: 120, payer: 'personal', pool: null, spendable: 120 };
vi.mock('@/lib/mcp/credit-account', () => ({ creditAccountFor: async () => account }));
vi.mock('@/lib/mcp/public-catalog', () => ({ listPublicMcpTools: () => [] }));

import { GET } from './route';

beforeEach(() => { account = { personalBalance: 120, payer: 'personal', pool: null, spendable: 120 }; });

const at = new Date().toISOString();
const row = (channel: string | null, credits: number, tool = 'search_contractors', status = 'success') => ({
  user_email: 'u@example.com', tool_name: tool, status, credits_charged: credits, created_at: at, channel,
});

describe('/api/mcp/account usage totals', () => {
  it('counts legacy NULL-channel and ChatGPT calls, excludes Ask Mindy calls', async () => {
    db = fakeDb({
      mcp_call_log: [
        row(null, 10),                       // Claude/general MCP
        row(null, 5, 'lookup_sam_entity'),   // legacy
        row('chatgpt', 10),                  // ChatGPT MCP
        row('app_chat', 0),                  // Ask Mindy
        row('app_chat', 0, 'add_contacts_to_crm', 'blocked_policy'),
      ],
    });
    const res = await GET(new NextRequest('http://localhost/api/mcp/account'));
    const body = await res.json();
    expect(body.usage.totalCalls).toBe(3);
    expect(body.usage.totalCredits).toBe(25);
    expect(body.recentCalls.map((r: { tool_name: string }) => r.tool_name)).not.toContain('add_contacts_to_crm');
  });

  it('is identical to before for an account with no Ask Mindy activity', async () => {
    db = fakeDb({ mcp_call_log: [row(null, 10), row('chatgpt', 5)] });
    const body = await (await GET(new NextRequest('http://localhost/api/mcp/account'))).json();
    expect(body.usage).toMatchObject({ totalCalls: 2, totalCredits: 15 });
  });
});

describe('/api/mcp/account balance', () => {
  it('a personal account is unchanged: balance = personal balance, no team pool', async () => {
    db = fakeDb({ mcp_call_log: [] });
    const body = await (await GET(new NextRequest('http://localhost/api/mcp/account'))).json();
    expect(body).toMatchObject({ balance: 120, personalBalance: 120, payer: 'personal', teamPool: null });
  });

  it('a pooled Team-seat member sees the POOL as their balance (their calls bill it), not personal 0', async () => {
    account = {
      personalBalance: 0, payer: 'pool', spendable: 6000,
      pool: { poolId: 'p1', orgId: 'o1', orgName: 'Acme team', balance: 6000, monthlyCredits: 3000, seatLimit: 2 },
    };
    db = fakeDb({ mcp_call_log: [] });
    const body = await (await GET(new NextRequest('http://localhost/api/mcp/account'))).json();
    expect(body).toMatchObject({
      balance: 6000, personalBalance: 0, payer: 'pool',
      teamPool: { orgName: 'Acme team', balance: 6000, monthlyCredits: 3000, seatLimit: 2 },
    });
  });

  it('an unreadable pool is null (unknown), never the personal 0', async () => {
    account = {
      personalBalance: 0, payer: 'pool', spendable: null,
      pool: { poolId: 'p1', orgId: 'o1', orgName: 'Acme team', balance: null, monthlyCredits: null, seatLimit: null },
    };
    db = fakeDb({ mcp_call_log: [] });
    const body = await (await GET(new NextRequest('http://localhost/api/mcp/account'))).json();
    expect(body.balance).toBeNull();
  });
});

describe('/api/mcp/account balance read error (#1975)', () => {
  it('an unreadable personal balance is 503, never a 0-credit balance', async () => {
    db = fakeDb({ mcp_call_log: [] });
    account = { personalBalance: null, payer: 'personal', pool: null, spendable: null };
    const res = await GET(new NextRequest('http://localhost/api/mcp/account'));
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body).not.toHaveProperty('balance');
  });

  it('a pooled member whose personal read failed still sees the pool balance', async () => {
    db = fakeDb({ mcp_call_log: [] });
    account = {
      personalBalance: null, payer: 'pool', spendable: 6000,
      pool: { poolId: 'p1', orgId: 'o1', orgName: 'Acme team', balance: 6000, monthlyCredits: 3000, seatLimit: 2 },
    };
    const res = await GET(new NextRequest('http://localhost/api/mcp/account'));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ balance: 6000, personalBalance: null, payer: 'pool' });
  });
});
