import { NextRequest, NextResponse } from 'next/server';
import { verifyAdminAuth } from '@/lib/admin-identity';
import { getReadClient, getWriteClient } from '@/lib/supabase/server-clients';
import { fetchAllPaged } from '@/lib/supabase/paged-read';
import { easternDate } from '@/lib/admin/date-range';
import {
  NEW_REGISTRANT_COLUMNS,
  describeRegistrantCoverage,
  resolveRegistrantRange,
  toRegistrantCsv,
  type NewRegistrantRow,
  type RegistrantCoverage,
} from '@/lib/sam/new-registrants';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/admin/new-sam-registrants[?from=YYYY-MM-DD][&to=YYYY-MM-DD][&format=json]
 * Auth: the admin password in the `x-admin-password` HEADER, or an admin session (verifyAdminAuth).
 * A `?password=` is refused outright: a query-string secret lands in access logs, proxies and
 * browser history.
 *
 * Businesses whose FIRST SAM.gov registration falls in [from, to] (default: last 7 days),
 * as a spreadsheet (CSV download). Grants-only registrants (Z1) are excluded. No emails:
 * SAM's public data does not carry them.
 *
 * Every answer carries `coverage`: how many rows have a first-registration date at all and the
 * newest one stored. Until migration 20261123_sam_entities_registration_dates.sql is applied AND
 * the extract import has re-run, no row has one, and the JSON says `not_backfilled` instead of
 * reporting zero new contractors. A spreadsheet is refused (409) for any state that would be an
 * empty file that looks like a measured zero.
 */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.has('password')) {
    return NextResponse.json(
      { success: false, message: 'Send the admin password in the x-admin-password header, not the URL.' },
      { status: 400 },
    );
  }
  const auth = await verifyAdminAuth(req, req.headers.get('x-admin-password'));
  if (!auth.ok) {
    return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
  }

  const range = resolveRegistrantRange(sp.get('from'), sp.get('to'), easternDate(Date.now()));
  if ('error' in range) {
    return NextResponse.json({ success: false, message: range.error }, { status: 400 });
  }

  let rows: NewRegistrantRow[];
  let coverage: RegistrantCoverage;
  try {
    const sb = getReadClient();
    rows = await fetchAllPaged<NewRegistrantRow>(() =>
      sb
        .from('sam_entities')
        // truncation-ok: read through fetchAllPaged (1,000-row pages, stable order by date then uei), so every row is read.
        .select(NEW_REGISTRANT_COLUMNS.join(','))
        .gte('initial_registration_date', range.from)
        .lte('initial_registration_date', range.to)
        .or('purpose_of_registration.is.null,purpose_of_registration.neq.Z1')
        .order('initial_registration_date', { ascending: false })
        .order('uei', { ascending: true }),
    );

    // Head counts go to the primary: the read replica returns a NULL count for head requests.
    const populated = await getWriteClient()
      .from('sam_entities')
      .select('uei', { count: 'exact', head: true })
      .not('initial_registration_date', 'is', null);
    if (populated.error) throw new Error(populated.error.message);
    const newest = await sb
      .from('sam_entities')
      .select('initial_registration_date')
      .not('initial_registration_date', 'is', null)
      .order('initial_registration_date', { ascending: false })
      .limit(1);
    if (newest.error) throw new Error(newest.error.message);
    const newestRow = (newest.data?.[0] ?? null) as { initial_registration_date?: string | null } | null;
    coverage = {
      populatedRows: typeof populated.count === 'number' ? populated.count : null,
      newestDate: newestRow?.initial_registration_date ?? null,
    };
  } catch (err) {
    // A missing column (migration not applied) or a DB error is NOT an empty list.
    return NextResponse.json(
      { success: false, message: `Could not read new registrants: ${err instanceof Error ? err.message : String(err)}` },
      { status: 500 },
    );
  }

  const status = describeRegistrantCoverage(coverage, range, rows.length);

  if (sp.get('format') === 'json') {
    return NextResponse.json({
      success: true,
      message: status.message,
      data: { ...range, count: status.downloadable ? rows.length : null, coverage: { ...coverage, ...status }, rows },
    });
  }

  if (!status.downloadable) {
    return NextResponse.json({ success: false, message: status.message, data: { ...range, coverage: { ...coverage, ...status } } }, { status: 409 });
  }

  return new NextResponse(toRegistrantCsv(rows), {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="new-sam-registrants-${range.from}-to-${range.to}.csv"`,
      'Cache-Control': 'no-store',
      'X-Row-Count': String(rows.length),
      'X-Coverage-State': status.state,
    },
  });
}
