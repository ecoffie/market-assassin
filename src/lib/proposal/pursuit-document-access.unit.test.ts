/**
 * Ask Mindy's pursuit DOCUMENT reads (search_my_pursuit_documents): owner, an authorized coach in the client's
 * context, or an explicit member whose pursuit author is a real member. Never workspace_id alone; an unknown
 * membership is 'error' (documents unavailable), never "not found" or "no documents".
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { authorizePursuitDocumentRead, authorizePursuitRead } from './pursuit-access';
import type { MembershipUsability } from '@/lib/app/workspace';

const ID = '11111111-2222-4333-8444-555555555555';
const req = { headers: { get: () => null } };
const sbWith = (row: Record<string, unknown> | null, error: unknown = null) => ({
  from: () => { const b: Record<string, unknown> = { select: () => b, eq: () => b, maybeSingle: async () => ({ data: row, error }) }; return b; },
}) as never;
const PURSUIT = { id: ID, user_email: 'author@acme.example', workspace_id: 'acme.example' };
const ws = (workspaceId: string, asClient = false) => async () => ({ workspaceId, asClient });
const usability = (v: MembershipUsability) => async () => v;

describe('authorizePursuitDocumentRead', () => {
  it('a STRANGER auto-joined into the same domain workspace cannot read the documents', async () => {
    // even if the stranger still resolved to the shared workspace, the author is not a sharing member -> not found
    expect(await authorizePursuitDocumentRead(sbWith(PURSUIT), req, 'stranger@acme.example', ID, { resolveWorkspace: ws('acme.example'), authorUsability: usability('not_usable') }))
      .toEqual({ ok: false, reason: 'not_found' });
    // after #3087 the stranger resolves to their own workspace: still not found
    expect(await authorizePursuitDocumentRead(sbWith(PURSUIT), req, 'stranger@acme.example', ID, { resolveWorkspace: ws('stranger@acme.example'), authorUsability: usability('usable') }))
      .toEqual({ ok: false, reason: 'not_found' });
  });
  it('an INVITED teammate in the pursuit\'s workspace (author a real member) can read them', async () => {
    expect(await authorizePursuitDocumentRead(sbWith(PURSUIT), req, 'mate@acme.example', ID, { resolveWorkspace: ws('acme.example'), authorUsability: usability('usable') }))
      .toEqual({ ok: true });
  });
  it('an authorized COACH in the client\'s context can read them', async () => {
    const clientPursuit = { id: ID, user_email: 'client@biz.example', workspace_id: 'client-ws' };
    expect(await authorizePursuitDocumentRead(sbWith(clientPursuit), req, 'coach@coaching.example', ID, { resolveWorkspace: ws('client-ws', true), authorUsability: usability('not_usable') }))
      .toEqual({ ok: true });
  });
  it('the owner can always read their own; an unknown membership is "error" (never not found / no documents)', async () => {
    expect(await authorizePursuitDocumentRead(sbWith(PURSUIT), req, 'author@acme.example', ID, { resolveWorkspace: ws('x'), authorUsability: usability('unknown') })).toEqual({ ok: true });
    expect(await authorizePursuitDocumentRead(sbWith(PURSUIT), req, 'mate@acme.example', ID, { resolveWorkspace: ws('acme.example'), authorUsability: usability('unknown') }))
      .toEqual({ ok: false, reason: 'error' });
    const { WorkspaceAccessUnknownError } = await import('@/lib/app/workspace');
    expect(await authorizePursuitDocumentRead(sbWith(PURSUIT), req, 'mate@acme.example', ID, { resolveWorkspace: async () => { throw new WorkspaceAccessUnknownError(); } }))
      .toEqual({ ok: false, reason: 'error' });
    expect(await authorizePursuitDocumentRead(sbWith(null, { message: 'boom' }), req, 'mate@acme.example', ID)).toEqual({ ok: false, reason: 'error' });
  });
  it('workspace_id alone is never enough: a different resolved workspace is not found', async () => {
    expect(await authorizePursuitDocumentRead(sbWith(PURSUIT), req, 'mate@acme.example', ID, { resolveWorkspace: ws('other.example'), authorUsability: usability('usable') }))
      .toEqual({ ok: false, reason: 'not_found' });
  });
  it('the chat route authorizes document reads with it, and the tool maps "error" to unavailable', () => {
    const route = readFileSync(`${process.cwd()}/src/app/api/app/chat/route.ts`, 'utf8');
    expect(route).toMatch(/authorize: \(pipelineId\) => authorizePursuitDocumentRead\(getSupabase\(\), request, auth\.email!, pipelineId\)/);
    const tool = readFileSync(`${process.cwd()}/src/lib/chat/tier0-tools.ts`, 'utf8');
    expect(tool).toMatch(/access\.reason === 'error'\s*\n\s*\? denied\('pursuit_unavailable'/);
  });
  it('every document route shares the rule: authorizePursuitRead reports an unknown membership as error (503), not fewer documents', async () => {
    const { WorkspaceAccessUnknownError } = await import('@/lib/app/workspace');
    expect(await authorizePursuitRead(sbWith(PURSUIT), req, 'mate@acme.example', ID, async () => { throw new WorkspaceAccessUnknownError(); }))
      .toEqual({ ok: false, reason: 'error' });
    expect(await authorizePursuitRead(sbWith(PURSUIT), req, 'author@acme.example', ID)).toEqual({ ok: true });
  });
  it('document download answers 503 on a failed lookup or an unknown access check (never "not found")', () => {
    const dl = readFileSync(`${process.cwd()}/src/app/api/app/proposal/doc-download/route.ts`, 'utf8');
    expect(dl).toMatch(/if \(docErr\) \{[\s\S]{0,400}status: 503/);
    expect(dl).toMatch(/access\.reason === 'error'\) \{\s*\n\s*return NextResponse\.json\(\{ success: false, error: 'Could not check access to this document\. Try again\.' \}, \{ status: 503 \}\)/);
  });
});

