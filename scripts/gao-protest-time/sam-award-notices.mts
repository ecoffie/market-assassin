/**
 * Study 5, protocol v2 amendment 2 (docs/research/gao-protest-time/protocol-v2-amendment-2.md): find the SAM.gov award notice
 * for each still-unidentified protest's solicitation. A LOCAL job: it needs the SAM key. It is read-only everywhere: a SELECT
 * on Mindy's sam_opportunities cache, then live SAM.gov Opportunities API searches.
 *
 *   npx tsx --env-file=.env.local scripts/gao-protest-time/sam-award-notices.mts --dry-run   # cache only; prints planned live calls
 *   npx tsx --env-file=.env.local scripts/gao-protest-time/sam-award-notices.mts             # writes sam-award-notices.json
 *
 * - Cache first (rule 6): sam_opportunities matched on solicitation_number. Live only for cases the cache can't answer.
 * - At most 60 live calls (--max-live N lowers it). One call per case: solnum + ptype=a, posted [F-330d, F+30d].
 * - Uses Mindy's shared SAM key rotation order (SAM_API_KEY_1..10, SAM_API_KEY, SAM_API_KEY_BACKUP) via SamKeyWalker:
 *   fails over on 401/403/429, aborts immediately if every key is unusable, and refuses to write when live checks fail.
 * - Key values are never printed or written. Request URLs are logged with the key removed.
 * - Writes only docs/research/gao-protest-time/sam-award-notices.json. No database writes.
 */
import { createClient } from '@supabase/supabase-js';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isKeyUnusableStatus, SamKeyWalker, samKeySlots } from '../../src/lib/sam/key-health';
import { DAY } from './decide';
import { nameMatches } from './usaspending';

const ROOT = resolve(import.meta.dirname, '..', '..');
const STUDY = join(ROOT, 'docs', 'research', 'gao-protest-time');
const argv = process.argv.slice(2);
const DRY = argv.includes('--dry-run');
const mi = argv.indexOf('--max-live');
const MAX_LIVE = Math.min(60, mi >= 0 ? Number(argv[mi + 1]) : 60);
if (!Number.isFinite(MAX_LIVE) || MAX_LIVE < 0) throw new Error('--max-live must be 0..60');

const norm = (s: string) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const mdy = (ms: number) => { const d = new Date(ms); return `${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}/${d.getUTCFullYear()}`; };
const t = (s: string) => Date.parse(`${s.slice(0, 10)}T00:00:00Z`);

export interface Notice { source: 'cache' | 'live'; notice_id: string; solicitation: string; type: string | null; award_number: string | null; awardee: string | null; award_date: string | null; office_code: string | null; posted: string | null }
export interface CaseNotices { cache_checked: boolean; live_checked: boolean; notices: Notice[]; note: string }
export interface LiveCaseInput { b_number: string; F: string; solicitations: string[] }
export interface LiveLookupResult { liveCalls: number; liveChecked: number; abortedReason: string | null }

const redactKey = (s: string) => s.replace(/api_key=[^&\s]+/gi, 'api_key=[REDACTED]');

/** Pure guard: refuses to treat a failed or zero-checked live run as a valid negative result. */
export function liveRunFailure(needLiveCount: number, res: LiveLookupResult): string | null {
  if (needLiveCount === 0) return null;
  if (res.abortedReason) {
    return `${res.abortedReason} (${res.liveChecked} of ${needLiveCount} live-needed case(s) checked before abort; refusing to write sam-award-notices.json)`;
  }
  if (res.liveChecked === 0) {
    return `0 of ${needLiveCount} live-needed case(s) completed a live SAM check (${res.liveCalls} call(s) made); refusing to write an invalid negative result`;
  }
  return null;
}

/** Run live SAM award-notice lookups with shared key rotation, fail-fast on all-keys-unusable, and backoff on non-OK errors. */
export async function runLiveLookups(
  needLive: LiveCaseInput[],
  out: Record<string, CaseNotices>,
  opts: { maxLive: number; walker: SamKeyWalker; fetchImpl?: typeof fetch; sleepMs?: (ms: number) => Promise<void> },
): Promise<LiveLookupResult> {
  if (!needLive.length) return { liveCalls: 0, liveChecked: 0, abortedReason: null };
  if (opts.walker.size === 0) return { liveCalls: 0, liveChecked: 0, abortedReason: 'No SAM_API_KEY* slots configured in environment' };
  const fetchImpl = opts.fetchImpl ?? fetch;
  const sleepMs = opts.sleepMs ?? ((ms: number) => new Promise<void>((s) => setTimeout(s, ms)));

  let liveCalls = 0;
  let liveChecked = 0;
  let abortedReason: string | null = null;
  let lastStatus = 0;

  for (let i = 0; i < needLive.length; i++) {
    const r = needLive[i];
    if (liveCalls >= opts.maxLive) { out[r.b_number].note = `live cap ${opts.maxLive} reached: not looked up`; continue; }
    const F = t(r.F);
    const sol = r.solicitations[0] as string;
    const q = new URLSearchParams({ solnum: sol, ptype: 'a', postedFrom: mdy(F - 330 * DAY), postedTo: mdy(F + 30 * DAY), limit: '25' });

    let attempted = false;
    while (true) {
      const samKey = opts.walker.current();
      if (!samKey) { abortedReason = opts.walker.message(lastStatus); break; }
      if (liveCalls >= opts.maxLive) { out[r.b_number].note = `live cap ${opts.maxLive} reached: not looked up`; break; }
      liveCalls++;
      attempted = true;
      try {
        const res = await fetchImpl(`https://api.sam.gov/opportunities/v2/search?${q}&api_key=${encodeURIComponent(samKey)}`);
        if (isKeyUnusableStatus(res.status)) {
          lastStatus = res.status;
          // null = the reply could not be read, which is not the same as an empty reply.
          const body = await res.text().catch(() => null);
          out[r.b_number].note = `live SAM HTTP ${res.status}${body === null ? ', reply unreadable' : ''} (${q.toString()})`;
          if (!opts.walker.fail(res.status, body)) {
            abortedReason = opts.walker.message(res.status);
            break;
          }
          continue; // retry this same case with the next key slot
        }
        if (!res.ok) {
          out[r.b_number].note = `live SAM HTTP ${res.status} (${q.toString()})`;
          break;
        }
        const j: any = await res.json();
        for (const o of j.opportunitiesData ?? []) if (norm(o.solicitationNumber) === norm(sol)) out[r.b_number].notices.push(fromRaw(o, 'live'));
        out[r.b_number].live_checked = true;
        liveChecked++;
        out[r.b_number].note = out[r.b_number].notices.length ? '' : `no award notice in SAM for ${q.toString()}`;
        break;
      } catch (e) {
        out[r.b_number].note = `live SAM request failed: ${redactKey((e as Error).message).slice(0, 80)}`;
        break;
      }
    }

    if (abortedReason) break;
    if (attempted && i < needLive.length - 1) await sleepMs(7000); // stay under the 10/min key limit (including after 5xx/network errors)
  }

  return { liveCalls, liveChecked, abortedReason };
}

/** Office code from an award notice: first 6 letters/digits of the award number, else the last element of fullParentPathCode. */
export function noticeOffice(awardNumber: string | null | undefined, fullParentPathCode: string | null | undefined): string | null {
  const a = norm(awardNumber ?? '');
  if (a.length >= 8) return a.slice(0, 6);
  const last = String(fullParentPathCode ?? '').split('.').pop();
  const o = norm(last ?? '');
  return o.length >= 4 ? o : null;
}

function fromRaw(raw: any, source: 'cache' | 'live', fallback: Partial<Notice> = {}): Notice {
  const award = raw?.award ?? {};
  return {
    source, notice_id: raw?.noticeId ?? fallback.notice_id ?? '', solicitation: raw?.solicitationNumber ?? fallback.solicitation ?? '',
    type: raw?.type ?? raw?.baseType ?? fallback.type ?? null,
    award_number: award.number ?? null, awardee: award.awardee?.name ?? fallback.awardee ?? null,
    award_date: award.date ?? fallback.award_date ?? null,
    office_code: noticeOffice(award.number, raw?.fullParentPathCode), posted: raw?.postedDate ?? fallback.posted ?? null,
  };
}

async function main() {
  const rows = JSON.parse(readFileSync(join(STUDY, 'identified-v2b.json'), 'utf8')).rows as any[];
  const scope = rows.filter((r) => r.rule === 'none' && r.solicitations.length);
  console.log(`${scope.length} cases in scope (amendment 2)`);
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing (run with --env-file=.env.local)');
  const db = createClient(url, key, { auth: { persistSession: false } });

  const out: Record<string, CaseNotices> = {};
  const needLive: LiveCaseInput[] = [];
  for (const r of scope) {
    const notices: Notice[] = [];
    let note = '';
    for (const sol of r.solicitations as string[]) {
      // Read-only SELECT. Match exact, then letters/digits only (stored numbers keep their dashes).
      const { data, error } = await db.from('sam_opportunities')
        .select('notice_id, solicitation_number, notice_type, notice_type_code, awardee_name, award_date, posted_date, raw_data')
        .or(`solicitation_number.eq.${sol},solicitation_number.eq.${norm(sol)}`).limit(50);
      if (error) { note = `cache read failed: ${error.message.slice(0, 80)}`; continue; }
      for (const d of data ?? []) {
        if (norm(d.solicitation_number) !== norm(sol)) continue;
        const isAward = d.notice_type_code === 'a' || /award/i.test(d.notice_type ?? '') || !!d.awardee_name;
        if (!isAward) continue;
        notices.push(fromRaw(d.raw_data, 'cache', { notice_id: d.notice_id, solicitation: d.solicitation_number, type: d.notice_type, awardee: d.awardee_name, award_date: d.award_date, posted: d.posted_date }));
      }
    }
    out[r.b_number] = { cache_checked: !note, live_checked: false, notices, note };
    if (!notices.length) needLive.push(r);
  }
  const slots = samKeySlots();
  console.log(`cache: ${scope.length - needLive.length} case(s) answered; ${needLive.length} would need a live SAM call (cap ${MAX_LIVE}); SAM slots: ${slots.map((s) => s.slot).join(', ') || 'none'}`);
  if (DRY) { console.log('DRY RUN: no live call made, nothing written.'); return; }

  const liveRes = await runLiveLookups(needLive, out, { maxLive: MAX_LIVE, walker: new SamKeyWalker(slots) });
  const failure = liveRunFailure(needLive.length, liveRes);
  if (failure) {
    console.error(`ERROR: ${failure}`);
    process.exitCode = 1;
    return;
  }
  // Protocol: a notice whose awardee is the protester is not the protested award.
  for (const r of scope) {
    const o = out[r.b_number];
    const before = o.notices.length;
    o.notices = o.notices.filter((n) => !(n.awardee && nameMatches(r.protester, n.awardee)));
    if (before && !o.notices.length) o.note = 'only award notice(s) to the protester itself: dropped';
  }
  writeFileSync(join(STUDY, 'sam-award-notices.json'), JSON.stringify({ protocol: 'protocol-v2-amendment-2.md', built_at: new Date().toISOString(), live_calls: liveRes.liveCalls, live_checked: liveRes.liveChecked, cases: out }, null, 1) + '\n');
  const found = Object.values(out).filter((x) => x.notices.length).length;
  console.log(`done: ${found} of ${scope.length} cases have an award notice; ${liveRes.liveChecked} of ${needLive.length} live-checked (${liveRes.liveCalls} live SAM call(s))`);
}
if (process.argv[1]?.endsWith('sam-award-notices.mts')) await main();
