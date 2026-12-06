import { describe, it, expect, vi } from 'vitest';
import { executeRecordAction, parseRecordAction, recordConfirmLine, RECORD_BUTTON } from './record-writes';

const P = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const evt = (name: string, args: unknown, extra: Record<string, unknown> = {}) => ({ type: 'action', id: 'r1', name, args, needs_confirm: true, ...extra });
const res = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body }) as unknown as Response;

describe('parseRecordAction (client re-validation of #2631 events)', () => {
  it('accepts the four Phase C actions with valid args', () => {
    expect(parseRecordAction(evt('pursuits.add', { kind: 'opportunity', notice_id: 'abc123def' }))?.args).toEqual({ kind: 'opportunity', notice_id: 'abc123def' });
    expect(parseRecordAction(evt('pursuits.add', { kind: 'recompete', contract_id: 'W912DY-20-D-0001' }))?.args).toEqual({ kind: 'recompete', contract_id: 'W912DY-20-D-0001' });
    expect(parseRecordAction(evt('pursuits.remove', { pursuit_id: P }))?.args).toEqual({ pursuit_id: P });
    expect(parseRecordAction(evt('pursuits.remove', { notice_id: 'abc123def' }))?.args).toEqual({ notice_id: 'abc123def' });
    expect(parseRecordAction(evt('pursuits.set_stage', { pursuit_id: P, stage: 'bidding' }))?.args).toEqual({ pursuit_id: P, stage: 'bidding' });
    expect(parseRecordAction(evt('opportunities.save', { notice_id: 'abc123def' }))?.args).toEqual({ notice_id: 'abc123def' });
  });
  it('refuses unknown names, archived stage, both/neither remove targets, bad ids, mixed add targets, no confirm flag', () => {
    expect(parseRecordAction(evt('pursuits.delete_all', {}))).toBeNull();
    expect(parseRecordAction(evt('pursuits.set_stage', { pursuit_id: P, stage: 'archived' }))).toBeNull();
    expect(parseRecordAction(evt('pursuits.set_stage', { pursuit_id: 'not-a-uuid', stage: 'won' }))).toBeNull();
    expect(parseRecordAction(evt('pursuits.remove', { pursuit_id: P, notice_id: 'abc123def' }))).toBeNull();
    expect(parseRecordAction(evt('pursuits.remove', {}))).toBeNull();
    expect(parseRecordAction(evt('pursuits.add', { kind: 'opportunity', notice_id: 'abc123def', contract_id: 'X' }))).toBeNull();
    expect(parseRecordAction(evt('opportunities.save', { notice_id: '<script>' }))).toBeNull();
    expect(parseRecordAction(evt('opportunities.save', { notice_id: 'abc123def' }, { needs_confirm: false }))).toBeNull();
  });
  it('button labels match the model wording (Add / Remove / Move / Save) and the line names the record', () => {
    expect(RECORD_BUTTON).toEqual({ 'pursuits.add': 'Add', 'pursuits.remove': 'Remove', 'pursuits.set_stage': 'Move', 'opportunities.save': 'Save' });
    expect(recordConfirmLine(parseRecordAction(evt('pursuits.set_stage', { pursuit_id: P, stage: 'submitted' }))!)).toBe('Move this pursuit to Submitted');
    expect(recordConfirmLine(parseRecordAction(evt('pursuits.add', { kind: 'recompete', contract_id: 'FA8501-24-D-0005' }))!)).toBe('Add recompete FA8501-24-D-0005 to My Pursuits');
  });
});

describe('executeRecordAction: the route each page button uses', () => {
  it('add / remove → POST /api/app/mindy-actions with confirmed:true; the route\'s own line is shown', async () => {
    const f = vi.fn(async () => res(200, { ok: true, message: 'Added to My Pursuits.', already: false }));
    const out = await executeRecordAction(f, 'pro@example.com', parseRecordAction(evt('pursuits.add', { kind: 'opportunity', notice_id: 'abc123def' }))!);
    expect(out).toEqual({ ok: true, message: 'Added to My Pursuits.', already: false });
    const [url, email, init] = f.mock.calls[0] as unknown as [string, string, RequestInit];
    expect(url).toBe('/api/app/mindy-actions');
    expect(email).toBe('pro@example.com');
    expect(JSON.parse(String(init.body))).toEqual({ email: 'pro@example.com', action_id: 'r1', name: 'add_to_pursuits', args: { kind: 'opportunity', notice_id: 'abc123def' }, confirmed: true });
    const g = vi.fn(async () => res(200, { ok: true, message: 'Already removed.', already: true }));
    const r2 = await executeRecordAction(g, 'pro@example.com', parseRecordAction(evt('pursuits.remove', { pursuit_id: P }))!);
    expect(JSON.parse(String((g.mock.calls[0] as unknown as [string, string, RequestInit])[2].body)).name).toBe('remove_from_pursuits');
    expect(r2).toMatchObject({ ok: true, already: true });
  });
  it('set_stage → PATCH /api/pipeline {id, user_email, stage}; a 404 says nothing changed', async () => {
    const f = vi.fn(async () => res(200, {}));
    const out = await executeRecordAction(f, 'pro@example.com', parseRecordAction(evt('pursuits.set_stage', { pursuit_id: P, stage: 'won' }))!);
    const [url, , init] = f.mock.calls[0] as unknown as [string, string, RequestInit];
    expect(url).toBe('/api/pipeline');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(String(init.body))).toEqual({ id: P, user_email: 'pro@example.com', stage: 'won' });
    expect(out).toEqual({ ok: true, message: 'Moved to Won.' });
    const nf = await executeRecordAction(vi.fn(async () => res(404, {})), 'pro@example.com', parseRecordAction(evt('pursuits.set_stage', { pursuit_id: P, stage: 'won' }))!);
    expect(nf.ok).toBe(false);
    expect(nf.message).toMatch(/not found .* Nothing was changed/);
  });
  it('save → POST /api/opportunities/save {email, noticeId, source}; a refused write or a network error is a plain failure', async () => {
    const f = vi.fn(async () => res(200, { success: true }));
    await executeRecordAction(f, 'pro@example.com', parseRecordAction(evt('opportunities.save', { notice_id: 'abc123def' }))!);
    expect(JSON.parse(String((f.mock.calls[0] as unknown as [string, string, RequestInit])[2].body))).toEqual({ email: 'pro@example.com', noticeId: 'abc123def', source: 'manual' });
    expect((await executeRecordAction(vi.fn(async () => res(500, {})), 'p@x.com', parseRecordAction(evt('opportunities.save', { notice_id: 'abc123def' }))!)).ok).toBe(false);
    expect((await executeRecordAction(vi.fn(async () => { throw new Error('net'); }), 'p@x.com', parseRecordAction(evt('opportunities.save', { notice_id: 'abc123def' }))!)).message).toMatch(/connection/);
    const refused = await executeRecordAction(vi.fn(async () => res(400, { ok: false, message: 'That opportunity was not in this answer.' })), 'p@x.com', parseRecordAction(evt('pursuits.add', { kind: 'opportunity', notice_id: 'abc123def' }))!);
    expect(refused).toEqual({ ok: false, message: 'That opportunity was not in this answer.' });
  });
});
