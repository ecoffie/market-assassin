/**
 * Growth agents — pure rules (no I/O). Everything here is unit-tested and decides WHAT may happen; the store,
 * sender and webhook hook only carry it out.
 *
 * Plan: "Mindy $1M MRR Autonomous Growth Blueprint". AI agents (Hermes, on the ops Mac mini) only WRITE and
 * REVIEW drafts. Code decides triggers, numbers, links, who may be contacted and whether anything is sent.
 */

export const WORKFLOWS = ['recovery', 'expansion', 'content'] as const;
export type Workflow = (typeof WORKFLOWS)[number];

export const MODES = ['shadow', 'copilot', 'autonomous', 'paused'] as const;
export type Mode = (typeof MODES)[number];

export const STATUSES = [
  'new', 'drafted', 'spec_passed', 'ready',
  'shadow_logged', 'awaiting_approval', 'approved', 'sending', 'sent',
  'rejected', 'suppressed', 'blocked', 'closed',
] as const;
export type Status = (typeof STATUSES)[number];

/** Rows a duplicate trigger must not re-create (mirrors uq_growth_agent_queue_open_stage). */
export const OPEN_STATUSES: readonly Status[] = ['new', 'drafted', 'spec_passed', 'ready', 'awaiting_approval', 'approved', 'sending'];

export const MAX_ATTEMPTS = 3;
export const BREAKER_FAILURES = 3;

export const isWorkflow = (v: unknown): v is Workflow => typeof v === 'string' && (WORKFLOWS as readonly string[]).includes(v);
export const isStatus = (v: unknown): v is Status => typeof v === 'string' && (STATUSES as readonly string[]).includes(v);

// ─────────────────────────────────────────────────────────────────────────────
// Status moves an AGENT may make (Hermes checkers / writers). Everything else (sent, shadow_logged, approval) is
// reserved for the sender and for humans.
// ─────────────────────────────────────────────────────────────────────────────

const AGENT_MOVES: Record<string, readonly Status[]> = {
  // writer saves a draft: new -> drafted (save_draft)
  drafted: ['spec_passed', 'new', 'suppressed'], // spec checker
  spec_passed: ['ready', 'new', 'suppressed'], // compliance checker
};

export type MoveResult =
  | { ok: true; status: Status; attempts: number; alert?: string }
  | { ok: false; error: string };

/**
 * An agent asks to move a row. A move back to `new` is a FAILED check: attempts +1, and the third failure blocks the
 * row instead (guardrail 5: max 3 Maker-Checker loops) and asks for a human.
 */
export function agentMove(current: { status: string; attempts: number }, to: string): MoveResult {
  if (!isStatus(to)) return { ok: false, error: `unknown status "${to}"` };
  const allowed = AGENT_MOVES[current.status];
  if (!allowed || !allowed.includes(to)) {
    return { ok: false, error: `an agent may not move a row from "${current.status}" to "${to}"` };
  }
  if (to === 'new') {
    const attempts = current.attempts + 1;
    if (attempts >= MAX_ATTEMPTS) {
      return { ok: true, status: 'blocked', attempts: MAX_ATTEMPTS, alert: `blocked after ${MAX_ATTEMPTS} failed checks` };
    }
    return { ok: true, status: 'new', attempts };
  }
  return { ok: true, status: to, attempts: current.attempts };
}

/** A writer may save a draft only on a `new` row. */
export function canSaveDraft(status: string): boolean {
  return status === 'new';
}

// ─────────────────────────────────────────────────────────────────────────────
// What the sender does with a `ready` row. Two independent switches must BOTH allow a real email: the workflow's
// mode (database, human-owned) and GROWTH_AGENT_SEND='on' (production env, Eric-owned).
// ─────────────────────────────────────────────────────────────────────────────

export type SendDecision = 'skip' | 'log' | 'ask' | 'send';

export function decideSend(mode: string, sendSwitch: string | undefined): SendDecision {
  if (mode === 'paused') return 'skip';
  if (mode === 'copilot') return 'ask';
  if (mode === 'autonomous') return sendSwitch === 'on' ? 'send' : 'log';
  return 'log'; // shadow, or anything unknown: never send
}

// ─────────────────────────────────────────────────────────────────────────────
// Drafts. Writers never type links, names or amounts: they write {{placeholders}} and code fills them.
// ─────────────────────────────────────────────────────────────────────────────

export const PLACEHOLDER_RE = /\{\{\s*([a-z_]+)\s*\}\}/g;

export function fillPlaceholders(text: string, values: Record<string, string | null | undefined>): { text: string; missing: string[] } {
  const missing = new Set<string>();
  const out = text.replace(PLACEHOLDER_RE, (_m, key: string) => {
    const v = values[key];
    if (v === undefined || v === null || v === '') {
      missing.add(key);
      return `{{${key}}}`;
    }
    return v;
  });
  return { text: out, missing: [...missing] };
}

/** A draft is "Subject: ...", a blank line, then the body. */
export function parseDraft(draft: string): { subject: string; body: string } | null {
  const m = /^\s*Subject:\s*(.+?)\s*\r?\n\s*\r?\n([\s\S]+)$/i.exec(draft || '');
  if (!m) return null;
  const subject = m[1].trim();
  const body = m[2].trim();
  if (!subject || !body || subject.length > 200) return null;
  return { subject, body };
}

/** Raw links, emails-as-links and dollar amounts typed by a writer are refused: they must come from placeholders. */
export function typedValuesIn(draft: string): string[] {
  const found: string[] = [];
  const stripped = draft.replace(PLACEHOLDER_RE, '');
  for (const m of stripped.matchAll(/https?:\/\/\S+|www\.\S+/gi)) found.push(m[0]);
  for (const m of stripped.matchAll(/\bcus_[A-Za-z0-9]+/g)) found.push(m[0]);
  for (const m of stripped.matchAll(/\$\s?\d[\d,]*(\.\d+)?/g)) found.push(m[0]);
  return found;
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Plain-text body → simple HTML paragraphs, with bare https links made clickable. */
export function bodyToHtml(body: string): string {
  return body
    .split(/\r?\n\s*\r?\n/)
    .map((p) => escapeHtml(p.trim()).replace(/\r?\n/g, '<br>'))
    .filter(Boolean)
    .map((p) => `<p>${p.replace(/https:\/\/[^\s<]+/g, (u) => `<a href="${u}">${u}</a>`)}</p>`)
    .join('\n');
}

// ─────────────────────────────────────────────────────────────────────────────
// Free-to-Trial nudge trigger (expansion workflow).
// A free user who has viewed FREE_TRIAL_NUDGE_VIEWS distinct solicitations has hit a value moment:
// code enqueues a nudge row (stage `free_to_trial_3viewed`) so a writer can draft a trial pitch. The
// threshold is on DISTINCT solicitations (the same notice viewed twice is one value signal, not two).
// ─────────────────────────────────────────────────────────────────────────────

/** `metadata.action` values that count as viewing a solicitation — a listing/detail open. Both real view
 *  emitters log `event_type: 'tool_use'` and put the token in `metadata.action`: the map's `listing_open`
 *  (src/app/opportunity-map/route.ts `__track('tool_use','listing_open',…)`) and the app feed's
 *  `open_details` (AlertsPanel.tsx `trackAlertEvent('tool_use', alert, 'open_details')`). Mirrors the
 *  `listing_open` step of analytics/journey-steps.ts. `click` is excluded: too generic on its own. */
export const SOLICITATION_VIEW_TOKENS = ['listing_open', 'open_details'] as const;

/** The value-moment threshold: a free user who viewed this many DISTINCT solicitations gets a trial nudge. */
export const FREE_TRIAL_NUDGE_VIEWS = 3;

export interface SolicitationViewEvent {
  /** The event's `metadata.action` (NOT its event_type, which is the generic 'tool_use'). */
  action: string | null;
  /** The notice/opportunity id carried in the event metadata. Null/absent events do not count. */
  noticeId: string | null;
}

/**
 * Count the DISTINCT solicitations viewed: unique non-null notice ids on view events. The same notice
 * viewed again is counted once. Null/absent notice ids and non-view actions are ignored.
 * Pure: the DB read (queue.distinctSolicitationsViewedBy) maps onto this shape.
 */
export function distinctSolicitationsViewed(
  events: readonly SolicitationViewEvent[],
  viewTokens: readonly string[] = SOLICITATION_VIEW_TOKENS,
): number {
  const tokens = new Set(viewTokens);
  const seen = new Set<string>();
  for (const e of events) {
    if (!e || !e.noticeId) continue;
    if (!e.action || !tokens.has(e.action)) continue;
    seen.add(e.noticeId);
  }
  return seen.size;
}

/**
 * Is the free-to-trial value moment reached? Unknown (null) is NEVER "due" — never nudge on a guess
 * (the engagement read may have failed; unknown is never zero, CLAUDE.md §5).
 */
export function freeTrialNudgeDue(viewedSolicitations: number | null): boolean {
  return typeof viewedSolicitations === 'number' && viewedSolicitations >= FREE_TRIAL_NUDGE_VIEWS;
}

// ─────────────────────────────────────────────────────────────────────────────
// Recovery triggers.
// ─────────────────────────────────────────────────────────────────────────────

export interface RecoveryFacts {
  first_name: string | null;
  plan: string | null;
  amount_due: string | null;
  stage: string;
  failed_at: string;
  attempt_count: number | null;
  last_3_actions: string[];
  /** False when the activity read failed: the writer must not imply anything about usage. */
  actions_known: boolean;
}

export function formatMoney(cents: number | null | undefined, currency: string | null | undefined): string | null {
  if (typeof cents !== 'number' || !Number.isFinite(cents)) return null;
  const cur = (currency || 'usd').toUpperCase();
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur }).format(cents / 100);
  } catch {
    return null;
  }
}

export function firstNameOf(name: string | null | undefined): string | null {
  const first = (name || '').trim().split(/\s+/)[0] || '';
  return /^[\p{L}][\p{L}'’-]{0,39}$/u.test(first) ? first : null;
}

/** Engagement event types → short plain labels. Email opens/clicks are not "using Mindy". */
export function actionLabels(eventTypes: string[], max = 3): string[] {
  const out: string[] = [];
  for (const t of eventTypes) {
    if (!t || /^email_/.test(t) || /^(page_view|session_start|login|link_click)$/.test(t)) continue;
    const label = t.replace(/[_-]+/g, ' ').trim().toLowerCase();
    if (label && !out.includes(label)) out.push(label);
    if (out.length >= max) break;
  }
  return out;
}

/** Which follow-up dunning stage (if any) is due for an unpaid row first queued at `day0At`. */
export function dunningStageDue(day0At: Date, now: Date, existingStages: string[]): 'dunning_day3' | 'dunning_day7' | null {
  const days = (now.getTime() - day0At.getTime()) / 86_400_000;
  if (days >= 7 && !existingStages.includes('dunning_day7')) return 'dunning_day7';
  if (days >= 3 && days < 7 && !existingStages.includes('dunning_day3')) return 'dunning_day3';
  return null;
}

/** Constant-time compare for the ops secret header. False when the secret is unset (fail closed). */
export function verifyOpsSecret(authorization: string | null | undefined, expected: string | undefined): boolean {
  if (!expected || expected.length < 24 || !authorization) return false;
  const given = authorization.replace(/^Bearer\s+/i, '');
  const a = new TextEncoder().encode(given);
  const b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a[i % (a.length || 1)] || 0) ^ (b[i % b.length] || 0);
  return diff === 0;
}

/**
 * Is an email-guard block (sendEmail's onBlocked reason) final for this row? Only a failed suppression LOOKUP and
 * the per-recipient daily cap clear by themselves; every other reason (suppressed:<why>, synthetic or reserved
 * address, an unknown reason) is final, so the row is parked instead of retried every run.
 */
export function blockIsFinal(reason: string | null): boolean {
  if (!reason) return true;
  return !(reason === 'suppression_check_failed' || reason.startsWith('daily_cap'));
}

// ─────────────────────────────────────────────────────────────────────────────
// Expansion offers (Phase 3). Code picks who gets an offer and which one; a writer only drafts the words.
//   annual_offer: a loyal Pro Monthly customer is offered the annual plan (savings computed live at send time).
//   team_plan:    a loyal Pro Monthly customer whose coworkers (same company email domain) also use Mindy.
// ─────────────────────────────────────────────────────────────────────────────

export const EXPANSION_OFFER_STAGES = ['annual_offer', 'team_plan'] as const;
export type ExpansionOfferStage = (typeof EXPANSION_OFFER_STAGES)[number];
/** Paid on Pro Monthly at least this long. */
export const EXPANSION_MIN_TENURE_DAYS = 45;
/** Used Mindy on at least this many distinct days in the last EXPANSION_ACTIVE_WINDOW_DAYS. */
export const EXPANSION_MIN_ACTIVE_DAYS = 3;
export const EXPANSION_ACTIVE_WINDOW_DAYS = 7;
/** At most one expansion offer per customer in this many days. */
export const EXPANSION_REOFFER_DAYS = 90;

// Personal mailbox providers: two Gmail users are not coworkers.
const PERSONAL_MAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'ymail.com', 'hotmail.com', 'outlook.com', 'live.com', 'msn.com',
  'aol.com', 'icloud.com', 'me.com', 'mac.com', 'protonmail.com', 'proton.me', 'gmx.com', 'mail.com', 'zoho.com',
  'yandex.com', 'comcast.net', 'verizon.net', 'att.net', 'sbcglobal.net', 'cox.net', 'charter.net', 'example.com',
]);

/** The company domain of an email, or null for a personal mailbox / malformed address. */
export function companyDomainOf(email: string | null | undefined): string | null {
  const m = /^[^@\s]+@([a-z0-9.-]+\.[a-z]{2,})$/.exec((email || '').trim().toLowerCase());
  if (!m) return null;
  return PERSONAL_MAIL_DOMAINS.has(m[1]) ? null : m[1];
}

/** Coworkers already on Mindy → pitch Team; otherwise pitch annual. Unknown (null) never claims coworkers. */
export function expansionOfferFor(teammates: number | null): ExpansionOfferStage {
  return teammates !== null && teammates >= 1 ? 'team_plan' : 'annual_offer';
}

/** Is a customer loyal enough for an offer? Unknown activity (null) is never "due". */
export function expansionDue(tenureDays: number, activeDays: number | null): boolean {
  return tenureDays >= EXPANSION_MIN_TENURE_DAYS && activeDays !== null && activeDays >= EXPANSION_MIN_ACTIVE_DAYS;
}

/** Yearly savings of annual over 12 monthly payments, in cents. Null when unknown or not a saving. */
export function annualSavingsCents(monthlyCents: number | null | undefined, annualCents: number | null | undefined): number | null {
  if (typeof monthlyCents !== 'number' || typeof annualCents !== 'number') return null;
  if (!Number.isFinite(monthlyCents) || !Number.isFinite(annualCents) || monthlyCents <= 0 || annualCents <= 0) return null;
  const saving = monthlyCents * 12 - annualCents;
  return saving > 0 ? saving : null;
}
