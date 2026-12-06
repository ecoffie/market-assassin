/**
 * Cron: Backfill SAM attachments (resourceLinks) on existing rows.
 *
 * SAM's list endpoint (/opportunities/v2 search) returns resourceLinks
 * as null on every row — only the per-opportunity detail endpoint
 * includes the actual file URLs. So unlike the pointOfContact /
 * officeAddress / additionalInfoLink fields (which the list endpoint
 * already populated and the static backfill admin endpoint pulls out
 * of raw_data), attachments require one SAM API call per opportunity.
 *
 * Plan:
 *   - Pull a batch of rows where attachments = '[]' AND we haven't
 *     yet attempted a detail fetch (tracked by attachments column
 *     being '[]' AND raw_data->'noticeId' present so we have an ID
 *     to fetch).
 *   - Hit SAM's opportunities search filtered by that single
 *     noticeId. The response always includes resourceLinks (an
 *     array of file URLs) plus a few other detail-only fields.
 *   - Write the resolved attachments array back into the row.
 *     Sentinel mark (single-entry array with `_no_attachments`) for
 *     opps that genuinely have no attachments so we don't retry them.
 *   - 200ms gap between requests so we don't burst the per-minute
 *     SAM quota.
 *
 * Schedule: vercel.json runs this once daily (UTC 5:00). 50 opps
 * per run × 30 days = 1,500 rows/month per SAM key. We have 4 keys
 * rotating so the budget is comfortable.
 *
 * Manual trigger:
 *   curl 'https://getmindy.ai/api/cron/backfill-sam-attachments?password=$ADMIN_PASSWORD&limit=100'
 */
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getAttachmentDrainKeys, getRotatedSAMKey } from '@/lib/sam/utils';
import { fetchNoticeResources } from '@/lib/sam/fetch-notice-resources';
import { hasValidCronSecret } from '@/lib/cron/cron-request-auth';
import { reportCronOutcome } from '@/lib/cron-self-report';

// Fired by exactly ONE cron_jobs row.
const CRON_JOB_NAME = 'backfill-sam-attachments';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

// Bumped 50→150 (2026-07-06) to drain the ~17K attachment backlog faster now that the
// fetch mechanism works. 150 × 200ms ≈ 30s + fetch time, safely within maxDuration=60.
// Quota-aware: SAM allows 1,000/key/day × 2 working keys = 2,000/day shared across ALL
// SAM crons (alerts, sync, descriptions…). Running this a few times/day via the
// dispatcher drains ~600-900/day while leaving headroom. Don't crank this to the moon.
const MAX_PER_RUN = 150;
const SAM_REQUEST_DELAY_MS = 200;

function getSupabase() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

function authorized(request: NextRequest): boolean {
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret) {
    const auth = request.headers.get('authorization') || '';
    if (auth === `Bearer ${cronSecret}`) return true;
  }
  if (hasValidCronSecret(request)) return true;
  const password = new URL(request.url).searchParams.get('password');
  return password === process.env.ADMIN_PASSWORD;
}

async function sleep(ms: number) {
  await new Promise((r) => setTimeout(r, ms));
}

// Attachment discovery moved to src/lib/sam/fetch-notice-resources.ts, which hits SAM's
// per-notice resources endpoint (/opps/v3/opportunities/{id}/resources). The OLD approach
// here used /v2/search?noticeId=X to re-discover resourceLinks, but that search endpoint
// returns NOTHING for most individual notices — verified 2026-07-06, 16,976 rows all failed
// it. The resources endpoint returns the real files (with names) AND external links, and
// resolves the same notices the search endpoint couldn't. See fetch-notice-resources.ts.

export async function GET(request: NextRequest) {
  if (!authorized(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const limit = Math.min(
    parseInt(new URL(request.url).searchParams.get('limit') || String(MAX_PER_RUN), 10) || MAX_PER_RUN,
    200
  );

  // Prefer a DEDICATED drain key (SAM_ATTACHMENT_DRAIN_KEY) if set, so this backlog drain
  // gets its own ~1,000/day SAM quota instead of eating into the shared rotation that
  // alerts/sync/descriptions rely on. Falls back to the normal rotation if unset — so
  // once the backlog is drained and the key is removed, this cron keeps working normally.
  // KEY POOL, not one key. This ran on a single SAM_ATTACHMENT_DRAIN_KEY (~1,000
  // calls/day) against a 14,660-row active queue — roughly two weeks. The SOW backfill
  // finished its checkable work on 2026-08-04 in about two minutes and left 9 dedicated
  // keys idle, so the attachment drain borrows them: same isolation from alerts/sync,
  // ~9x the quota. Those 14,660 rows are also what BLOCKS the 6,118 opportunities the
  // SOW job still cannot check, so this is the upstream constraint, not a side quest.
  const drainKeys = getAttachmentDrainKeys();
  let keyIdx = 0;
  const apiKey = drainKeys[0] || '';
  if (!apiKey) {
    return NextResponse.json(
      { success: false, error: 'SAM API key not configured' },
      { status: 500 }
    );
  }

  // ?retry-names=1 picks up rows we already populated but with the
  // "Document N" auto-numbered fallback (before the HEAD-for-filename
  // fix landed). Lets us refresh those once without re-doing all
  // attachment fetches.
  const retryNames = new URL(request.url).searchParams.get('retry-names') === '1';

  const supabase = getSupabase();

  // Pull rows we haven't yet attempted. Filter: attachments is the
  // empty default '[]'. We also require the row to be active and have
  // a notice_id so the SAM detail fetch can scope. Order newest first
  // — those are most likely to be browsed by users.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let queryBuilder: any = supabase
    .from('sam_opportunities')
    .select('id, notice_id')
    .eq('active', true)
    .not('notice_id', 'is', null)
    .order('posted_date', { ascending: false })
    .limit(limit);

  if (retryNames) {
    // Match auto-numbered fallback names (Document/Attachment N).
    queryBuilder = queryBuilder.or(
      'attachments->0->>name.like.Document %,attachments->0->>name.like.Attachment %',
    );
  } else {
    // Rows never resolved. Must catch BOTH shapes of "unresolved":
    //   - attachments IS NULL  (the nightly sync inserts NULL — ~59% of active rows)
    //   - attachments = '[]'   (older default)
    // The previous `eq('[]')` alone matched ZERO of the NULL rows, so the backfill
    // silently stopped covering ~17K opps once sync switched to NULL inserts.
    queryBuilder = queryBuilder.or('attachments.is.null,attachments.eq.[]');
  }

  const { data: rows, error } = await queryBuilder;

  if (error) {
    await reportCronOutcome(CRON_JOB_NAME, 'error', `fetch failed: ${error.message}`);
    return NextResponse.json(
      { success: false, error: `fetch failed: ${error.message}` },
      { status: 500 }
    );
  }

  if (!rows || rows.length === 0) {
    await reportCronOutcome(CRON_JOB_NAME, 'success');
    return NextResponse.json({
      success: true,
      message: 'No rows left to fetch attachments for',
      processed: 0,
    });
  }

  let withAttachments = 0;
  let withoutAttachments = 0;
  let failed = 0;
  const failures: Array<{ noticeId: string; reason: string }> = [];

  for (const row of rows) {
    // Fail over across the pool: a null result may be a 429 on the current key, so try
    // the next before recording a failure. Only when every key is spent do we give up on
    // the row and leave it unstamped for the next run.
    let attachments = await fetchNoticeResources(row.notice_id, drainKeys[keyIdx]);
    while (attachments === null && keyIdx < drainKeys.length - 1) {
      keyIdx++;
      attachments = await fetchNoticeResources(row.notice_id, drainKeys[keyIdx]);
    }

    if (attachments === null) {
      // Fetch failure (SAM down, rate limit, opp archived, etc).
      // Don't mark the row so we can retry on the next run.
      failed++;
      failures.push({ noticeId: row.notice_id, reason: 'SAM detail fetch failed' });
      await sleep(SAM_REQUEST_DELAY_MS);
      continue;
    }

    // Write back. If empty, use a sentinel single-entry array so the
    // eq '[]' filter no longer matches (avoids retrying forever) but
    // the UI can detect "intentionally no attachments" by the sentinel
    // shape.
    const toWrite = attachments.length > 0
      ? attachments
      : [{ _no_attachments: true }];

    const { error: updateError } = await supabase
      .from('sam_opportunities')
      .update({ attachments: toWrite })
      .eq('id', row.id);

    if (updateError) {
      failed++;
      failures.push({ noticeId: row.notice_id, reason: `db update: ${updateError.message}` });
    } else if (attachments.length > 0) {
      withAttachments++;
    } else {
      withoutAttachments++;
    }

    await sleep(SAM_REQUEST_DELAY_MS);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { count: remaining } = await (supabase
    .from('sam_opportunities')
    .select('id', { count: 'exact', head: true }) as any)
    .or('attachments.is.null,attachments.eq.[]')
    .eq('active', true);

  // TERMINAL SELF-REPORT. All 50 runs in the 30 days before this was wired were
  // recorded `dispatched` with http_status NULL: the loop is 150 notices × 200ms
  // plus fetch time, so it always outlives the dispatcher's 12s ack and this body
  // reaches a closed connection.
  //
  // EXECUTION vs ADVANCEMENT stay separate. Every row failing is the shape of a
  // spent/dead SAM key pool and advances nothing — error. Some failing is partial.
  // A run where SAM honestly reported no attachments is a success: the rows were
  // stamped with the sentinel, which IS advancement.
  const stamped = withAttachments + withoutAttachments;
  await reportCronOutcome(
    CRON_JOB_NAME,
    failed === 0 ? 'success' : stamped === 0 ? 'error' : 'partial',
    failed === 0
      ? undefined
      : `${failed}/${rows.length} notices failed (keys=${drainKeys.length})`,
  );

  return NextResponse.json({
    success: failed === 0,
    // Pool size, so a silent collapse back to one key is visible. If this reads 1
    // the drain is back on a single ~1,000/day key and the ETA is ~14 days again.
    keysAvailable: drainKeys.length,
    keyUsed: keyIdx,
    processed: rows.length,
    withAttachments,
    withoutAttachments,
    failed,
    remaining: remaining ?? null,
    failures: failures.slice(0, 10),
  });
}
