/**
 * Coverage-loop scout (READ-ONLY): which publishers post their acquisition forecast as a SAM.gov special notice?
 *   npx tsx --env-file=.env.local scripts/scout-sam-forecast-notices.mts            # last 400 days, active + archived
 *   npx tsx --env-file=.env.local scripts/scout-sam-forecast-notices.mts --days 730
 *
 * Reads OUR sam_opportunities only (never a live SAM call). Prints publishers whose forecast coverage is a gap first —
 * each is an adapter candidate even when the agency's own website blocks scripts (the attachment download is public).
 * Measured examples (2026-12-12): USTRANSCOM (XLSX, adapter in progress), DCSA (PDF), Millennium Challenge Corp (XLSX).
 */
import { createClient } from '@supabase/supabase-js';
import { groupForecastNotices, type SamNoticeRow } from '../src/lib/forecasts/sam-forecast-notices';
import { forecastAgencyCoverage } from '../src/mcp/tools/forecasts';

const daysArg = process.argv.indexOf('--days');
const days = daysArg > 0 ? Number(process.argv[daysArg + 1]) : 400;
const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

const PAGE = 1000;
const rows: SamNoticeRow[] = [];
for (let page = 0; page < 10; page++) {
  const { data, error } = await db.from('sam_opportunities')
    .select('notice_id, title, department, sub_tier, office, posted_date, active, attachments')
    .eq('notice_type', 'Special Notice')
    .ilike('title', '%forecast%')
    .gte('posted_date', since)
    .order('notice_id', { ascending: true })
    .range(page * PAGE, page * PAGE + PAGE - 1);
  if (error) throw new Error(`sam_opportunities read failed: ${error.message}`);
  rows.push(...((data ?? []) as SamNoticeRow[]));
  if ((data ?? []).length < PAGE) break;
  if (page === 9) throw new Error('More than 10,000 forecast-titled special notices — narrow --days; refusing a partial list');
}

const groups = groupForecastNotices(rows, (a) => forecastAgencyCoverage(a).coverage);
console.log(`Special notices with "forecast" in the title since ${since}: ${rows.length}; forecast documents from ${groups.length} publisher(s)\n`);
for (const g of groups) {
  const latest = g.notices[0];
  console.log(`${g.coverage.padEnd(14)} ${g.publisher}${g.department && g.department !== g.publisher ? ` (${g.department})` : ''} — ${g.notices.length} notice(s)`);
  console.log(`               newest ${latest.postedDate ?? '?'} ${latest.active ? 'active' : 'archived'} · ${latest.attachments} attachment(s) · ${latest.noticeId} · ${latest.title.slice(0, 90)}`);
}
