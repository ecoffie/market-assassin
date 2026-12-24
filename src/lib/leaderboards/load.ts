/**
 * What a /top/<slug> page shows, without ever starting a BigQuery job.
 *
 *   1. the cached ranking (written by the weekly snapshot-leaderboards cron);
 *   2. the newest saved ranking in leaderboard_snapshots, dated, with award counts "Not stated"
 *      (the snapshot table does not hold them);
 *   3. neither: throw a 5xx. Never "0 contractors ranked", never an empty table.
 */
import type { ListicleSpec } from '@/data/top-listicles';
import { fetchTopForListicle } from '@/lib/bigquery/listicle-fetch';
import { getLatestSnapshot } from './snapshots';
import { SeoTemporarilyUnavailableError } from '@/lib/seo/seo-unavailable';

export interface RankedContractor {
  recipient_uei: string;
  recipient_name: string;
  total_amount: number;
  /** Null when the source does not state it. */
  award_count: number | null;
}

export interface Ranking {
  rows: RankedContractor[];
  /** Set only when the page falls back to a saved ranking: the date it was saved. */
  savedOn: string | null;
}

export async function loadRanking(listicle: ListicleSpec, limit: number): Promise<Ranking> {
  const cached = await fetchTopForListicle(listicle, limit);
  if (cached.length > 0) return { rows: cached, savedOn: null };
  let saved;
  try {
    saved = await getLatestSnapshot(listicle.slug);
  } catch (e) {
    throw new SeoTemporarilyUnavailableError(`top ${listicle.slug}: cache cold, saved ranking unreadable: ${(e as Error).message}`);
  }
  if (!saved) throw new SeoTemporarilyUnavailableError(`top ${listicle.slug}: cache cold, no saved ranking`);
  return { rows: saved.rows.slice(0, limit).map((r) => ({ ...r, award_count: null })), savedOn: saved.date };
}
