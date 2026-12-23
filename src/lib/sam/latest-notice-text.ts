/**
 * The latest version's own text for notices a search is about to show.
 *
 * A search reads only the rows its filters matched. When the LATEST version of a solicitation says it is no longer
 * valid, canceled or restricted, but that version misses the search's keyword or filters ("This posting is no long
 * valid." has none of the words), the older version that did match would still be shown as open. This fetches every
 * version of the shown solicitation numbers posted on or after the oldest shown row, unfiltered, and reads the newest
 * one's text (regression case notice-body-overrides-status; adversarial pre-review 2026-12-22).
 *
 * A failed read changes nothing and says so (checked=false): unknown, never "still valid".
 */
import { readNoticeText, type NoticeTextStatus } from '@/lib/sam/notice-text-status';

export interface ShownNotice {
  notice_id?: string | null;
  solicitation_number?: string | null;
  posted_date?: string | null;
}

export interface LatestText {
  /** The newer version whose text decides, when it is not the shown row itself. */
  notice_id: string;
  posted_date: string | null;
  text: NoticeTextStatus;
}

const BATCH = 150;
const MAX_ROWS = 1000;

export function normSol(v: string | null | undefined): string {
  return String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function ms(v: string | null | undefined): number | null {
  const t = Date.parse(String(v ?? ''));
  return Number.isFinite(t) ? t : null;
}

/** Whether (aMs, aId) is a LATER version than (bMs, bId): newer posting, or the same posting with the greater notice_id. */
function isLater(aMs: number, aId: string | null | undefined, bMs: number, bId: string | null | undefined): boolean {
  if (aMs !== bMs) return aMs > bMs;
  return String(aId ?? '').localeCompare(String(bId ?? '')) > 0;
}

/**
 * For each shown row that has a NEWER version of the same solicitation number, that newer version's text (keyed by
 * the shown row's notice_id). Rows with no newer version are absent: their own text already decides.
 */
export async function newerVersionTexts(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: { from(table: string): any },
  shown: ShownNotice[],
): Promise<{ checked: boolean; byNotice: Map<string, LatestText> }> {
  const byNotice = new Map<string, LatestText>();
  const sols = Array.from(new Set(shown.map((r) => String(r.solicitation_number ?? '').trim()).filter((s) => normSol(s).length >= 6)));
  if (!sols.length) return { checked: true, byNotice };
  // Any dated version is later than an undated row, so the posted_date floor applies only when every row is dated
  // (Neon review on #3607: a mixed batch dropped a dated newer version of an undated row).
  const queried = shown.filter((r) => normSol(r.solicitation_number).length >= 6);
  const postedMs = queried.map((r) => ms(r.posted_date));
  const since = postedMs.length && postedMs.every((t) => t != null)
    ? new Date(Math.min(...(postedMs as number[]))).toISOString()
    : null;
  const versions: Array<{ notice_id: string; solicitation_number: string | null; posted_date: string | null; description: string | null }> = [];
  // A batch that returns exactly the row cap may have lost rows: what is found is real, what is missing is unknown.
  let truncated = false;
  // A failed batch makes the read unchecked, but what earlier batches found still counts (Neon review on #3607).
  let failed = false;
  try {
    for (let i = 0; i < sols.length; i += BATCH) {
      let q = client.from('sam_opportunities')
        .select('notice_id, solicitation_number, posted_date, description')
        .in('solicitation_number', sols.slice(i, i + BATCH));
      if (since) q = q.gte('posted_date', since);
      // Same order as isLater / selectCanonicalVersion, so a cut at the row cap never keeps an older tie (Codex round 9).
      const { data, error } = await q.order('posted_date', { ascending: false }).order('notice_id', { ascending: false }).limit(MAX_ROWS);
      if (error) {
        failed = true;
        break;
      }
      // A full window may have cut off another solicitation's newer versions: what was read still counts (newest
      // first, so each solicitation that appears has its newest row), but the rest is unknown (Max review on #3607).
      const got = (data || []) as typeof versions;
      if (got.length >= MAX_ROWS) truncated = true;
      versions.push(...got);
    }
  } catch {
    failed = true;
  }
  for (const row of shown) {
    const key = normSol(row.solicitation_number);
    if (!key) continue;
    const rowMs = ms(row.posted_date);
    let latest: (typeof versions)[number] | null = null;
    for (const v of versions) {
      if (normSol(v.solicitation_number) !== key || v.notice_id === row.notice_id) continue;
      const vMs = ms(v.posted_date);
      if (vMs == null) continue;
      // Same order as selectCanonicalVersion: posted_date, then notice_id, descending.
      if (rowMs != null && !isLater(vMs, v.notice_id, rowMs, row.notice_id)) continue;
      if (!latest || isLater(vMs, v.notice_id, ms(latest.posted_date) ?? -Infinity, latest.notice_id)) latest = v;
    }
    if (latest && row.notice_id) {
      byNotice.set(String(row.notice_id), {
        notice_id: latest.notice_id,
        posted_date: latest.posted_date,
        text: readNoticeText(latest.description, latest.solicitation_number),
      });
    }
  }
  return { checked: !truncated && !failed, byNotice };
}
