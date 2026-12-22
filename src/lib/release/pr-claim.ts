/**
 * Builder claims on a pull request (Eric, 2026-12-21: "Prevent duplicate builder dispatches through an atomic claim on
 * the PR, tied to its head SHA, with expiration and release handling").
 *
 * On 2026-12-21 a second builder pushed onto #3557, #3582 and #3589 while their author was still working, so two
 * sessions built the same fix. A builder now asks before it starts: it comments `/claim <holder> [minutes]` on the PR.
 *
 * Atomicity: `.github/workflows/pr-claim.yml` handles claim comments one at a time per PR (Actions `concurrency`), and
 * only its own comments (github-actions[bot]) are records. Every session posts as the same human account, so a
 * session cannot forge a record, and two requests can never both be granted. This module is the pure decision; the
 * script does the GitHub reads and the one write.
 *
 * A claim covers the head it was granted on. A new head (anyone's push) ends it, so a claim never stands for code its
 * holder did not see; the holder re-claims after pushing. It also ends when it expires, or when its holder releases it.
 */

export const CLAIM_MARKER = 'pr-claim:v1';
/** On every bot reply: the id of the command comment it answers, so each command is answered exactly once. */
export const REPLY_MARKER = 'pr-claim-reply:v1';
export const CLAIM_BOT = 'github-actions[bot]';
export const DEFAULT_MINUTES = 60;
export const MIN_MINUTES = 5;
export const MAX_MINUTES = 240;

export type ClaimRecord = {
  kind: 'claim' | 'release';
  pr: number;
  head_sha: string;
  holder: string;
  /** ISO time the record was written. */
  at: string;
  /** ISO time a claim stops counting. Null on a release. */
  expires_at: string | null;
};

export type ClaimCommand =
  | { kind: 'claim'; holder: string; minutes: number }
  | { kind: 'release'; holder: string }
  | { kind: 'status' };

export type ClaimDecision =
  | { outcome: 'granted' | 'renewed'; record: ClaimRecord; message: string }
  | { outcome: 'released'; record: ClaimRecord; message: string }
  | { outcome: 'refused' | 'noop' | 'status'; record: null; message: string };

const HOLDER = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,63}$/;

/** The command in a comment's first line, or null when the comment is not one. Untrusted input: validated strictly. */
export function parseClaimCommand(body: string): ClaimCommand | null | { error: string } {
  const first = (body ?? '').replace(/\r\n?/g, '\n').split('\n')[0]!.trimEnd();
  const m = /^\/(claim-status|claim|release)(?=\s|$)(.*)$/i.exec(first);
  if (!m) return null;
  const verb = m[1]!.toLowerCase();
  const args = m[2]!.trim() === '' ? [] : m[2]!.trim().split(/\s+/);
  if (verb === 'claim-status') return args.length ? { error: '`/claim-status` takes no arguments' } : { kind: 'status' };
  const holder = args[0];
  if (!holder || !HOLDER.test(holder)) return { error: `\`/${verb}\` needs a holder name: 2-64 letters, digits, dot, dash, colon or underscore` };
  if (verb === 'release') return args.length > 1 ? { error: '`/release` takes only a holder name' } : { kind: 'release', holder };
  if (args.length > 2) return { error: '`/claim` takes a holder name and optional minutes' };
  let minutes = DEFAULT_MINUTES;
  if (args[1] !== undefined) {
    if (!/^\d{1,4}$/.test(args[1])) return { error: '`/claim` minutes must be a whole number' };
    minutes = Math.min(MAX_MINUTES, Math.max(MIN_MINUTES, Number(args[1])));
  }
  return { kind: 'claim', holder, minutes };
}

/** A record from a comment, only when github-actions[bot] wrote it and its JSON is complete. */
export function recordFromComment(comment: { login: string; userType: string | null; body: string }): ClaimRecord | null {
  if (comment.login !== CLAIM_BOT || comment.userType !== 'Bot') return null;
  const m = new RegExp(`<!-- ${CLAIM_MARKER} (\\{[^\\n]*\\}) -->`).exec(comment.body ?? '');
  if (!m) return null;
  try {
    const r = JSON.parse(m[1]!) as Partial<ClaimRecord>;
    if ((r.kind !== 'claim' && r.kind !== 'release') || typeof r.pr !== 'number' || typeof r.holder !== 'string') return null;
    if (typeof r.head_sha !== 'string' || !/^[0-9a-f]{40}$/i.test(r.head_sha) || typeof r.at !== 'string' || !Number.isFinite(Date.parse(r.at))) return null;
    if (r.kind === 'claim' && (typeof r.expires_at !== 'string' || !Number.isFinite(Date.parse(r.expires_at)))) return null;
    return { kind: r.kind, pr: r.pr, head_sha: r.head_sha.toLowerCase(), holder: r.holder, at: r.at, expires_at: r.kind === 'claim' ? r.expires_at! : null };
  } catch { // trap-ok: a record that cannot be read is not a record; the claim it may have held simply does not count
    return null;
  }
}

/** The claim that currently blocks other builders on this head, or null. Records must be in the order written. */
export function liveClaim(records: ClaimRecord[], pr: number, headSha: string, now: Date): ClaimRecord | null {
  const head = headSha.toLowerCase();
  let live: ClaimRecord | null = null;
  for (const r of records) {
    if (r.pr !== pr || r.head_sha !== head) continue;
    if (r.kind === 'claim') live = r;
    else if (live && r.holder === live.holder) live = null;
  }
  if (!live || !(Date.parse(live.expires_at!) > now.getTime())) return null;
  return live;
}

export function renderRecord(r: ClaimRecord): string {
  return `<!-- ${CLAIM_MARKER} ${JSON.stringify(r)} -->`;
}

export function decideClaim(records: ClaimRecord[], command: ClaimCommand, pr: number, headSha: string, now: Date): ClaimDecision {
  const head = headSha.toLowerCase();
  const short = head.slice(0, 9);
  const live = liveClaim(records, pr, head, now);
  if (command.kind === 'status') {
    return { outcome: 'status', record: null, message: live ? `Claimed by \`${live.holder}\` on \`${short}\` until ${live.expires_at}.` : `Unclaimed on \`${short}\`.` };
  }
  if (command.kind === 'release') {
    if (!live) return { outcome: 'noop', record: null, message: `Nothing to release: no live claim on \`${short}\`.` };
    if (live.holder !== command.holder) return { outcome: 'refused', record: null, message: `Refused: \`${live.holder}\` holds the claim on \`${short}\`, not \`${command.holder}\`.` };
    const record: ClaimRecord = { kind: 'release', pr, head_sha: head, holder: command.holder, at: now.toISOString(), expires_at: null };
    return { outcome: 'released', record, message: `Released by \`${command.holder}\` on \`${short}\`.` };
  }
  if (live && live.holder !== command.holder) {
    return { outcome: 'refused', record: null, message: `Refused: \`${live.holder}\` holds this PR at \`${short}\` until ${live.expires_at}. Do not dispatch a second builder.` };
  }
  const expires = new Date(now.getTime() + command.minutes * 60_000).toISOString();
  const record: ClaimRecord = { kind: 'claim', pr, head_sha: head, holder: command.holder, at: now.toISOString(), expires_at: expires };
  return {
    outcome: live ? 'renewed' : 'granted',
    record,
    message: `${live ? 'Renewed' : 'Granted'}: \`${command.holder}\` holds this PR at \`${short}\` until ${expires}. A new push ends the claim; re-claim after pushing.`,
  };
}

/** The command comment ids the bot has already answered. Only the bot's own comments count. */
export function answeredIds(comments: Array<{ login: string; userType: string | null; body: string }>): Set<number> {
  const done = new Set<number>();
  for (const c of comments) {
    if (c.login !== CLAIM_BOT || c.userType !== 'Bot') continue;
    const m = new RegExp(`<!-- ${REPLY_MARKER} \\{"to":(\\d+)\\} -->`).exec(c.body ?? '');
    if (m) done.add(Number(m[1]));
  }
  return done;
}

export function renderReply(to: number, message: string, record: ClaimRecord | null): string {
  return `PR claim: ${message}\n\n<!-- ${REPLY_MARKER} {"to":${to}} -->${record ? `\n${renderRecord(record)}` : ''}`;
}
