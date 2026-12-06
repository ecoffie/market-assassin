/**
 * GET /api/cron/published-urls: daily check that every URL we print still works (docs/ops/published-urls.txt,
 * src/lib/ops/published-urls.ts).
 *
 * Auth: the CRON_SECRET bearer the dispatcher sends; ?test=true also accepts verified admin auth. Rejected before
 * any request goes out.
 * Outcome: any `fail` → HTTP 503 (cron_job_runs records it; the backstop) + one ops alert via sendOpsAlert (Slack,
 * per Eric's 2026-07-01 decision). Only `unknown` (network or Vercel firewall) → 200, no alert. Test mode never alerts.
 * The list file is bundled into this function by next.config.ts outputFileTracingIncludes.
 * A cron_jobs row is added only after the route is proven on production (Agent 4 owns that).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { authorizeCronRequest } from '@/lib/cron/cron-request-auth';
import { reportCronOutcome } from '@/lib/cron-self-report';
import { sendOpsAlert } from '@/lib/ops-alert';
import { OPS_INCIDENT_MARKER, raiseAlert, recoverAbsent } from '@/lib/ops/alert-incidents';
import { liveOpsDeps } from '@/lib/ops/alert-incidents-live';
import { alertHtml, checkPublishedUrls, parsePublishedUrls } from '@/lib/ops/published-urls';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const JOB_NAME = 'published-urls';

export async function GET(request: NextRequest) {
  const isTest = request.nextUrl.searchParams.get('test') === 'true';
  const auth = await authorizeCronRequest(request, { isTest });
  if (!auth.ok) return auth.response;

  let text: string;
  try {
    text = readFileSync(join(process.cwd(), 'docs/ops/published-urls.txt'), 'utf8');
  } catch {
    if (!isTest) await reportCronOutcome(JOB_NAME, 'error', 'published-urls.txt not bundled');
    return NextResponse.json({ success: false, error: 'list_unavailable' }, { status: 500 });
  }
  const { urls, errors } = parsePublishedUrls(text);
  if (errors.length) {
    if (!isTest) await reportCronOutcome(JOB_NAME, 'error', `list has ${errors.length} bad line(s)`);
    return NextResponse.json({ success: false, error: 'list_invalid', errors }, { status: 500 });
  }

  const checkedAt = new Date().toISOString();
  const results = await checkPublishedUrls(urls);
  const failed = results.filter((r) => r.status === 'fail');
  const unknown = results.filter((r) => r.status === 'unknown');
  console.log(`[published-urls] ${results.length} checked, ${failed.length} failed, ${unknown.length} unknown`);

  // Each broken URL is ONE incident (`url:<url>`): pages when it opens, silent while unchanged (daily digest), and one
  // "recovered" message when it answers correctly again (src/lib/ops/alert-incidents.ts). `unknown` changes nothing.
  // A URL whose incident could not be RECORDED falls back to the plain alert (listing only those URLs, so nothing is
  // paged twice), and the watchdog marker is written only when every failure has an incident.
  let alerted: boolean | 'skipped_test' | 'incidents' = false;
  const deps = isTest ? null : liveOpsDeps();
  let unrecorded = failed;
  if (deps) {
    const recorded = new Set<string>();
    for (const f of failed) {
      try {
        await raiseAlert({
          key: `url:${f.url}`,
          type: 'published_url_broken',
          owner: 'platform',
          severity: 'page',
          title: `Published URL broken: ${f.url} (expected ${f.expect}, got ${f.final_status ?? 'no response'})`,
          signature: `${f.url}|${f.final_status ?? 'none'}`,
          todo: `Restore the page or its redirect, or correct docs/ops/published-urls.txt if the URL was retired on purpose. Re-check with /api/cron/published-urls?test=true.`,
          detail: `${f.reason ?? ''}${f.chain.length ? ` Chain: ${f.chain.join(' · ')}` : ''}`.trim() || undefined,
        }, deps);
        recorded.add(f.url);
      } catch {
        console.error(`[published-urls] incident not recorded for ${f.url}, falling back to a plain alert`);
      }
    }
    try {
      const keepOpen = new Set(results.filter((r) => r.status !== 'pass').map((r) => `url:${r.url}`));
      await recoverAbsent('url:', keepOpen, deps); // only a PASS closes an incident
    } catch {
      console.error('[published-urls] incident recovery failed');
    }
    unrecorded = failed.filter((f) => !recorded.has(f.url));
  }
  const allRecorded = !!deps && unrecorded.length === 0;
  if (failed.length) {
    if (isTest) {
      alerted = 'skipped_test';
    } else {
      if (allRecorded) {
        alerted = 'incidents';
      } else {
        try {
          const r = await sendOpsAlert({
            subject: `Published URL broken: ${unrecorded.length} of ${results.length} (${unrecorded.map((f) => f.url).slice(0, 3).join(', ')})`,
            html: alertHtml(results, checkedAt),
            emailType: 'published_urls_alert',
            alertKey: 'published-urls',
          });
          alerted = r.ok;
        } catch {
          alerted = false;
        }
      }
      // The marker tells the dispatcher watchdog an incident owns this failure: ONLY when every failure has one.
      await reportCronOutcome(JOB_NAME, 'error', `${allRecorded ? `${OPS_INCIDENT_MARKER} ` : ''}broken: ${failed.map((f) => `${f.url} (${f.reason})`).join('; ')}`.slice(0, 500));
    }
  }

  return NextResponse.json(
    { success: failed.length === 0, checked_at: checkedAt, checked: results.length, failed: failed.length, unknown: unknown.length, alerted, results },
    { status: failed.length ? 503 : 200, headers: { 'cache-control': 'no-store' } },
  );
}
