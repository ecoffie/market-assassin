/**
 * Route-level (Codex pre-check on the workspace follow-ups): GET /api/app/relationships returns a contact link only
 * when the contact is the caller's own or sits in the CURRENT workspace. A link left in client A's workspace after
 * the contact moved to client B is never returned to a coach working in client A.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { readFileSync } from 'node:fs';

type Row = Record<string, unknown>;
const t = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, usability: 'usable' as 'usable' | 'not_usable' | 'unknown', viaOwner: false }));

vi.mock('@/lib/two-factor-session', () => ({ requireMIAuthSession: () => ({ ok: true }) }));
vi.mock('@/lib/entitlements/shadow', () => ({ shadowEntitlement: () => {} }));
vi.mock('@/lib/contractor-database', () => ({ searchContractors: async () => ({ contractors: [], total: 0 }) }));
vi.mock('@/lib/utils/command-info', () => ({ getAllCommands: () => [], getEnhancedAgencyInfo: () => null }));
vi.mock('@/lib/gov-contacts/contact-quality', () => ({ displayContactName: (x: unknown) => x }));
vi.mock('@/lib/proposal/pursuit-access', () => ({
  // When the test asks, defer to the route's owner-membership callback (the real canAccessPursuit does the same).
  canAccessPursuit: async (row: Row, _e: string, _r: unknown, _rw: unknown, ownerIsMember?: (o: string, w: string) => Promise<boolean>) =>
    t.viaOwner && ownerIsMember ? ownerIsMember(String(row.user_email), String(row.workspace_id)) : true,
}));
vi.mock('@/lib/app/workspace', async (orig) => ({
  ...(await orig<typeof import('@/lib/app/workspace')>()),
  // a coach authorized for client A
  resolveActiveWorkspace: async () => ({ workspaceId: 'client-a', asClient: true }),
  ensureWorkspaceMember: async () => ({ workspaceId: 'coach@coaching.example', member: null }),
  recordAppActivity: async () => {},
  memberUsabilityOf: async () => t.usability,
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    rpc: async () => ({ error: null }),
    from: (table: string) => {
      const filters: Array<(r: Row) => boolean> = [];
      const rows = () => (t.tables[table] || []).filter((r) => filters.every((f) => f(r)));
      const b: Record<string, unknown> = {
        select: () => b, order: () => b, limit: () => b, range: () => b, not: () => b,
        eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b; },
        in: (c: string, vs: unknown[]) => { filters.push((r) => vs.includes(r[c])); return b; },
        or: (expr: string) => {
          const parts = expr.split(',').map((p) => p.split('.eq.'));
          filters.push((r) => parts.some(([c, v]) => String(r[c]) === v));
          return b;
        },
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        then: (res: (v: unknown) => unknown) => res({ data: rows(), error: null }),
      };
      return b;
    },
  }),
}));

process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://localhost';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'x';
const pursuit = { id: 'p1', title: 'Roof repair', agency: 'Navy', stage: 'tracking', user_email: 'client@biz.example', workspace_id: 'client-a' };

beforeEach(() => {
  t.usability = 'usable'; t.viaOwner = false;
  t.tables = {
    mi_beta_contacts: [
      { id: 'c-moved', user_email: 'client@biz.example', workspace_id: 'client-b', full_name: 'Moved' },
      { id: 'c-here', user_email: 'client@biz.example', workspace_id: 'client-a', full_name: 'Here' },
      // the coach's OWN contact, now saved in another client's workspace
      { id: 'c-coach-moved', user_email: 'coach@coaching.example', workspace_id: 'client-b', full_name: 'Coach own' },
    ],
    mi_beta_contact_opportunity_links: [
      { id: 'l-moved', workspace_id: 'client-a', contact_id: 'c-moved', pipeline_id: 'p1', relationship_role: 'contact', user_pipeline: pursuit },
      { id: 'l-here', workspace_id: 'client-a', contact_id: 'c-here', pipeline_id: 'p1', relationship_role: 'contact', user_pipeline: pursuit },
      { id: 'l-coach-moved', workspace_id: 'client-a', contact_id: 'c-coach-moved', pipeline_id: 'p1', relationship_role: 'contact', user_pipeline: pursuit },
    ],
  };
});

describe('GET /api/app/relationships: links follow the contact\'s CURRENT workspace', () => {
  it('a link whose contact moved to another client is not returned (even the coach\'s OWN contact); a contact still here is', async () => {
    const { GET } = await import('./route');
    const res = await GET(new NextRequest('http://localhost/api/app/relationships?email=coach@coaching.example'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.links.map((l: { id: string }) => l.id)).toEqual(['l-here']);
  });

  it('an UNKNOWN pursuit-author membership marks the links partial (never a confident, possibly zero, count)', async () => {
    t.viaOwner = true;
    t.usability = 'unknown';
    const { GET } = await import('./route');
    const body = await (await GET(new NextRequest('http://localhost/api/app/relationships?email=coach@coaching.example'))).json();
    expect(body.links).toEqual([]);
    expect(body).toMatchObject({ partial: true, partialReason: 'pursuit_access_unknown' });
  });
  it('the panel shows a floor ("N+" or "—") when the links are partial', () => {
    const panel = readFileSync(`${process.cwd()}/src/components/app/panels/RelationshipsPanel.tsx`, 'utf8');
    expect(panel).toContain('setLinksPartial(data.partial === true);');
    expect(panel).toMatch(/linksPartial \? \(stats\.attached > 0 \? `\$\{stats\.attached\}\+` : '—'\) : stats\.attached/);
  });
});

