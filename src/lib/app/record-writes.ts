/**
 * Ask Mindy Phase C: confirm-carded writes to the customer's records in /app (pursuits.add, pursuits.remove,
 * pursuits.set_stage, opportunities.save; registry in src/lib/chat/app-actions/registry.ts, server #2631).
 *
 * Each runs through the route today's button uses, with the same auth and workspace headers:
 * - pursuits.add / pursuits.remove → POST /api/app/mindy-actions {email, action_id, name, args, confirmed: true}
 * - pursuits.set_stage → PATCH /api/pipeline {id, user_email, stage}
 * - opportunities.save → POST /api/opportunities/save {email, noticeId, source: 'manual'}
 * The client re-validates the event (the server already did, and refused any id not in the turn's tool results).
 */

export const RECORD_ACTIONS = ['pursuits.add', 'pursuits.remove', 'pursuits.set_stage', 'opportunities.save'] as const;
export type RecordActionName = (typeof RECORD_ACTIONS)[number];

export const PURSUIT_STAGES = ['tracking', 'pursuing', 'bidding', 'submitted', 'won', 'lost'] as const;
export type PursuitStage = (typeof PURSUIT_STAGES)[number];

/** Agent 1's model wording says "Click Add / Remove / Move / Save to …": keep these exact. */
export const RECORD_BUTTON: Record<RecordActionName, string> = {
  'pursuits.add': 'Add',
  'pursuits.remove': 'Remove',
  'pursuits.set_stage': 'Move',
  'opportunities.save': 'Save',
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOTICE = /^[A-Za-z0-9_-]{6,64}$/;
const PLAIN_ID = /^[A-Za-z0-9 ,.&()'/:_-]{1,64}$/;

export type RecordAction =
  | { id: string; name: 'pursuits.add'; args: { kind: 'opportunity'; notice_id: string } | { kind: 'recompete'; contract_id: string } }
  | { id: string; name: 'pursuits.remove'; args: { pursuit_id: string } | { notice_id: string } }
  | { id: string; name: 'pursuits.set_stage'; args: { pursuit_id: string; stage: PursuitStage } }
  | { id: string; name: 'opportunities.save'; args: { notice_id: string } };

export function parseRecordAction(evt: unknown): RecordAction | null {
  if (!evt || typeof evt !== 'object') return null;
  const e = evt as Record<string, unknown>;
  if (e.type !== 'action' || e.needs_confirm !== true || typeof e.id !== 'string' || !e.id || e.id.length > 128) return null;
  const a = (e.args && typeof e.args === 'object' ? e.args : {}) as Record<string, unknown>;
  const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  switch (e.name) {
    case 'pursuits.add':
      if (a.kind === 'opportunity' && NOTICE.test(s(a.notice_id)) && a.contract_id == null) return { id: e.id, name: 'pursuits.add', args: { kind: 'opportunity', notice_id: s(a.notice_id) } };
      if (a.kind === 'recompete' && PLAIN_ID.test(s(a.contract_id)) && a.notice_id == null) return { id: e.id, name: 'pursuits.add', args: { kind: 'recompete', contract_id: s(a.contract_id) } };
      return null;
    case 'pursuits.remove': {
      const hasP = a.pursuit_id != null, hasN = a.notice_id != null;
      if (hasP === hasN) return null;
      if (hasP) return UUID.test(s(a.pursuit_id)) ? { id: e.id, name: 'pursuits.remove', args: { pursuit_id: s(a.pursuit_id) } } : null;
      return NOTICE.test(s(a.notice_id)) ? { id: e.id, name: 'pursuits.remove', args: { notice_id: s(a.notice_id) } } : null;
    }
    case 'pursuits.set_stage':
      if (!UUID.test(s(a.pursuit_id)) || !(PURSUIT_STAGES as readonly string[]).includes(s(a.stage))) return null;
      return { id: e.id, name: 'pursuits.set_stage', args: { pursuit_id: s(a.pursuit_id), stage: s(a.stage) as PursuitStage } };
    case 'opportunities.save':
      return NOTICE.test(s(a.notice_id)) ? { id: e.id, name: 'opportunities.save', args: { notice_id: s(a.notice_id) } } : null;
    default:
      return null;
  }
}

const STAGE_LABEL: Record<PursuitStage, string> = { tracking: 'Tracking', pursuing: 'Pursuing', bidding: 'Bidding', submitted: 'Submitted', won: 'Won', lost: 'Lost' };

/** The one-line confirm text: what will happen, naming the record. */
export function recordConfirmLine(a: RecordAction): string {
  switch (a.name) {
    case 'pursuits.add':
      return a.args.kind === 'opportunity' ? `Add opportunity ${a.args.notice_id} to My Pursuits` : `Add recompete ${a.args.contract_id} to My Pursuits`;
    case 'pursuits.remove':
      return 'pursuit_id' in a.args ? 'Remove this pursuit from My Pursuits' : `Remove opportunity ${a.args.notice_id} from My Pursuits`;
    case 'pursuits.set_stage':
      return `Move this pursuit to ${STAGE_LABEL[a.args.stage]}`;
    case 'opportunities.save':
      return `Save opportunity ${a.args.notice_id} to your saved opportunities`;
  }
}

type Fetcher = (url: string, email: string, init?: RequestInit) => Promise<Response>;

export interface RecordWriteOutcome {
  ok: boolean;
  /** One line for the card. */
  message: string;
  already?: boolean;
}

const json = { 'Content-Type': 'application/json' };

/** Run one confirmed action through the route its page button uses. Never throws. */
export async function executeRecordAction(fetcher: Fetcher, email: string, a: RecordAction): Promise<RecordWriteOutcome> {
  try {
    if (a.name === 'pursuits.add' || a.name === 'pursuits.remove') {
      const res = await fetcher('/api/app/mindy-actions', email, {
        method: 'POST', headers: json,
        body: JSON.stringify({ email, action_id: a.id, name: a.name === 'pursuits.add' ? 'add_to_pursuits' : 'remove_from_pursuits', args: a.args, confirmed: true }),
      });
      const j = (await res.json().catch(() => null)) as { ok?: boolean; message?: string; already?: boolean } | null;
      if (res.ok && j?.ok) return { ok: true, message: j.message || (a.name === 'pursuits.add' ? 'Added to My Pursuits.' : 'Removed from My Pursuits.'), already: !!j.already };
      return { ok: false, message: j?.message || 'That change was not saved. Please try again.' };
    }
    if (a.name === 'pursuits.set_stage') {
      const res = await fetcher('/api/pipeline', email, {
        method: 'PATCH', headers: json,
        body: JSON.stringify({ id: a.args.pursuit_id, user_email: email, stage: a.args.stage }),
      });
      if (res.ok) return { ok: true, message: `Moved to ${STAGE_LABEL[a.args.stage]}.` };
      return { ok: false, message: res.status === 404 ? 'That pursuit was not found in your pipeline. Nothing was changed.' : 'That move was not saved. Please try again.' };
    }
    const res = await fetcher('/api/opportunities/save', email, {
      method: 'POST', headers: json,
      body: JSON.stringify({ email, noticeId: a.args.notice_id, source: 'manual' }),
    });
    if (res.ok) return { ok: true, message: 'Saved to your saved opportunities.' };
    return { ok: false, message: 'That opportunity was not saved. Please try again.' };
  } catch {
    return { ok: false, message: 'That change was not saved (connection problem). Please try again.' };
  }
}

/** Tell open panels their records changed (pipeline, saved opportunities). */
export function announceRecordsChanged(name: RecordActionName): void {
  try { window.dispatchEvent(new CustomEvent('mindy:records-changed', { detail: { name } })); } catch { /* no window */ }
}
