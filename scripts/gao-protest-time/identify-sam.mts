/**
 * Study 5, protocol v2 amendment 2: identification rule 4 (award notice office → protester's live award from that office).
 * Reads identified-v2b.json + sam-award-notices.json (from the local SAM job); public USAspending only; writes identified-v2c.json.
 * Rows identified, ambiguous or decided in pass 1 or 2 are copied unchanged.
 *
 *   NODE_USE_ENV_PROXY=1 npx tsx scripts/gao-protest-time/identify-sam.mts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DAY } from './decide';
import { candidates, nameMatches, type Candidate } from './usaspending';

const ROOT = resolve(import.meta.dirname, '..', '..');
const STUDY = join(ROOT, 'docs', 'research', 'gao-protest-time');
const norm = (p: string) => String(p ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const t = (s: string) => Date.parse(`${s.slice(0, 10)}T00:00:00Z`);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Pure: rule 4 over the protester's candidate awards, given the award-notice office codes and the protested award numbers. */
export function applyRule4(protester: string, F: string, offices: string[], awarded: string[], list: Candidate[]): { award: Candidate | null; rule: 'sam' | 'ambiguous' | 'none'; reason: string } {
  if (!offices.length) return { award: null, rule: 'none', reason: 'award notice has no office code' };
  const f = t(F), skip = new Set(awarded.map(norm));
  const ok = list.filter((x) => nameMatches(protester, x.recipient) && offices.some((o) => norm(x.piid).startsWith(o)) && !skip.has(norm(x.piid))
    && x.start && t(x.start) <= f && x.end && t(x.end) >= f - 30 * DAY);
  if (!ok.length) return { award: null, rule: 'none', reason: `award office ${offices.join('/')}: no award to the protester live at F` };
  const s = [...ok].sort((a, b) => t(a.end!) - t(b.end!));
  const after = s.filter((x) => t(x.end!) >= f);
  const pool = after.length ? after : s;
  if (pool.length > 1 && pool[1].piid !== pool[0].piid && Math.abs(t(pool[1].end!) - t(pool[0].end!)) <= 30 * DAY) return { award: null, rule: 'ambiguous', reason: `ambiguous incumbent: ${pool[0].piid}, ${pool[1].piid}` };
  return { award: pool[0], rule: 'sam', reason: `award notice office ${offices.join('/')} + name + live at F (${ok.length} candidate(s))` };
}

const DROPPED_SELF_NOTE = 'only award notice(s) to the protester itself: dropped';

/** Pure: refuses an all-unchecked sam-award-notices.json (e.g. from a 401 run) so unknown is never scored as negative. */
export function validateSamNotices(scope: Array<{ b_number: string }>, samCases: Record<string, any>): string | null {
  if (!scope.length) return null;
  const verified = scope.filter((r) => {
    const s = samCases[r.b_number];
    return !!s && ((s.notices?.length ?? 0) > 0 || !!s.live_checked || s.note === DROPPED_SELF_NOTE);
  }).length;
  if (verified === 0) {
    return `sam-award-notices.json has 0 live-checked or matched cases out of ${scope.length} in scope; refusing to treat failed/unchecked lookups as negative results`;
  }
  return null;
}

/** Pure: reason text when a case has no usable award notice, keeping unchecked lookups distinct from true negatives. */
export function emptyNoticeReason(s: { live_checked?: boolean; note?: string } | undefined): string {
  if (!s) return 'award notice lookup missing from sam-award-notices.json';
  if (s.live_checked || s.note === DROPPED_SELF_NOTE) return `no award notice found${s.note ? ` (${s.note})` : ''}`;
  return `award notice lookup incomplete (${s.note || 'not live-checked'})`;
}

async function main() {
  const prev = JSON.parse(readFileSync(join(STUDY, 'identified-v2b.json'), 'utf8')).rows as any[];
  const sam = JSON.parse(readFileSync(join(STUDY, 'sam-award-notices.json'), 'utf8')).cases as Record<string, any>;
  const scope = prev.filter((r) => r.rule === 'none' && r.solicitations.length);
  const bad = validateSamNotices(scope, sam);
  if (bad) {
    console.error(`ERROR: ${bad}`);
    process.exitCode = 1;
    return;
  }
  const out: any[] = [];
  for (const r of prev) {
    if (r.rule !== 'none') { out.push(r); continue; }
    if (!r.solicitations.length) { out.push({ ...r, pass: r.pass ?? 'v2b' }); continue; }
    const s = sam[r.b_number];
    if (!s || !s.notices?.length) { out.push({ ...r, pass: 'v2c', reason: emptyNoticeReason(s) }); continue; }
    const offices = [...new Set((s.notices as any[]).map((n) => n.office_code).filter(Boolean) as string[])];
    const awarded = (s.notices as any[]).map((n) => n.award_number).filter(Boolean);
    const F = Date.parse(`${r.F}T00:00:00Z`);
    const c = await candidates(r.protester, iso(F - 3 * 365 * DAY), iso(Date.parse(`${r.D}T00:00:00Z`) + 365 * DAY));
    const res = applyRule4(r.protester, r.F, offices, awarded, c.list);
    const reason = res.rule === 'none' && !c.ok ? `${res.reason}; recipient search capped or failed` : res.reason;
    out.push({ ...r, pass: 'v2c', rule: res.rule, award: res.award, reason });
    process.stdout.write(res.rule[0]);
  }
  writeFileSync(join(STUDY, 'identified-v2c.json'), JSON.stringify({ protocol: 'protocol-v2.md + amendments 1-2', built_at: new Date().toISOString(), rows: out }, null, 1) + '\n');
  const third = out.filter((r) => r.pass === 'v2c');
  console.log(`\nthird pass: ${third.length} cases; identified ${third.filter((r) => r.rule === 'sam').length}, ambiguous ${third.filter((r) => r.rule === 'ambiguous').length}, none ${third.filter((r) => r.rule === 'none').length}`);
}
if (process.argv[1]?.endsWith('identify-sam.mts')) await main();
