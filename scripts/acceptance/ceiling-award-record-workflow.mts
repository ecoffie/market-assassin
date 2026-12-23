/**
 * READ-ONLY customer-workflow check for the award ceiling a customer sees (PR #3630, FA857125P0025).
 *
 *   npx tsx scripts/acceptance/ceiling-award-record-workflow.mts
 *
 * What runs for real: `expiringContracts` (the get_expiring_contracts tool) and `findOpportunities` (the
 * find_opportunities tool, Coming back horizon), with their real queries, annotate.ts, competition lookup and cache
 * code, and the award record read LIVE from public USASpending (no key). What is a stand-in: the Supabase database.
 * A loopback HTTP server answers PostgREST requests for `recompete_opportunities` with ONE row built the way the
 * USASpending sync stores it (usaspending-sync.ts writes the obligated 'Award Amount' into potential_total_value),
 * and answers everything else with no rows. Nothing is written anywhere; no production service is contacted except
 * the public USASpending API.
 *
 * Exit 0 only when BOTH tools show the award record's ceiling, labelled `award_record`, and the obligation unchanged.
 */
import http from 'node:http';
import { execSync } from 'node:child_process';

const AWARD_ID = 'CONT_AWD_FA857125P0025_9700_-NONE-_-NONE-';

/** The fields of the public USASpending award record this check reads; every one may be absent. */
type Named = { name?: string | null };
type UsaAward = {
  total_obligation?: number | string | null; base_and_all_options?: number | string | null; piid?: string | null;
  description?: string | null;
  recipient?: { recipient_name?: string | null; recipient_uei?: string | null } | null;
  awarding_agency?: { toptier_agency?: Named | null; subtier_agency?: Named | null } | null;
  latest_transaction_contract_data?: { naics?: string | null; naics_description?: string | null; product_or_service_code?: string | null } | null;
  period_of_performance?: { start_date?: string | null; end_date?: string | null } | null;
  place_of_performance?: { state_code?: string | null; city_name?: string | null } | null;
};

async function liveAward(): Promise<UsaAward> {
  const r = await fetch(`https://api.usaspending.gov/api/v2/awards/${AWARD_ID}/`, { signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`USASpending award read failed: HTTP ${r.status}`);
  return r.json() as Promise<UsaAward>;
}

(async () => {
  const award = await liveAward();
  const obligated = Number(award.total_obligation);
  const ceiling = Number(award.base_and_all_options);
  const ltcd = award.latest_transaction_contract_data ?? {};
  const row = {
    contract_id: AWARD_ID,
    piid: award.piid,
    incumbent_name: award.recipient?.recipient_name ?? null,
    incumbent_uei: award.recipient?.recipient_uei ?? null,
    awarding_agency: award.awarding_agency?.toptier_agency?.name ?? null,
    awarding_sub_agency: award.awarding_agency?.subtier_agency?.name ?? null,
    naics_code: ltcd.naics ?? null,
    naics_description: ltcd.naics_description ?? null,
    psc_code: ltcd.product_or_service_code ?? null,
    description: award.description,
    total_obligation: obligated,
    potential_total_value: obligated, // what the sync stores: the obligation copied over (contract-value.ts)
    period_of_performance_start: award.period_of_performance?.start_date ?? null,
    period_of_performance_current_end: award.period_of_performance?.end_date ?? null,
    place_of_performance_state: award.place_of_performance?.state_code ?? null,
    place_of_performance_city: award.place_of_performance?.city_name ?? null,
    set_aside_type: null,
    set_aside_enriched: null,
    competition_type: null,
    number_of_offers: null,
    estimated_recompete_date: null,
    lead_time_months: null,
    recompete_likelihood: 'high',
    contract_type: 'PURCHASE ORDER',
    last_synced_at: new Date().toISOString(),
    source_url: `https://www.usaspending.gov/award/${AWARD_ID}`,
    data_source: 'usaspending',
    map_lat: null,
    map_lng: null,
  };

  const server = http.createServer((req, res) => {
    const url = req.url ?? '';
    const mine = url.includes('/rest/v1/recompete_opportunities');
    const body = mine ? [row] : [];
    const text = JSON.stringify(body);
    const accept = String(req.headers.accept ?? '');
    res.setHeader('content-type', 'application/json');
    res.setHeader('content-range', body.length ? `0-${body.length - 1}/${body.length}` : '*/0');
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.statusCode = 201; res.end(); return; }
    if (accept.includes('vnd.pgrst.object')) { res.statusCode = 406; res.end(JSON.stringify({ code: 'PGRST116', message: 'no rows' })); return; }
    res.end(req.method === 'HEAD' ? undefined : text);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as { port: number }).port;
  process.env.NEXT_PUBLIC_SUPABASE_URL = `http://127.0.0.1:${port}`;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'loopback-stand-in-key';
  process.env.SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;

  const { expiringContracts } = await import('@/mcp/tools/expiring-contracts');
  const { findOpportunities } = await import('@/lib/opportunities/find-opportunities');
  const { withoutDemandLogging } = await import('@/lib/coverage/log-gap');

  const sha = execSync('git rev-parse HEAD').toString().trim();
  console.log(`HEAD ${sha}`);
  console.log(`USASpending award record (live): total_obligation=${obligated} base_and_all_options=${ceiling}`);
  console.log(`stored row (sync shape):         total_obligation=${row.total_obligation} potential_total_value=${row.potential_total_value}`);

  // USASpending latency varies; a row the lookup budget missed is unknown BY DESIGN, so retry until both tools read the record.
  let e: Awaited<ReturnType<typeof expiringContracts>>['contracts'][number] | undefined;
  let f: Awaited<ReturnType<typeof findOpportunities>>['horizons']['coming_back']['items'][number] | undefined;
  let readByExpiring = false;
  let readByFind = false;
  for (let attempt = 1; attempt <= 5 && !(readByExpiring && readByFind); attempt++) {
    if (!readByExpiring) {
      const expiring = await expiringContracts({ naics: String(row.naics_code), state: String(row.place_of_performance_state) }, { competition: true });
      e = expiring.contracts.find((c) => c.piid === award.piid);
      readByExpiring = !!e && (e as { competition?: { source?: string } }).competition?.source !== 'none';
    }
    if (!readByFind) {
      const find = await withoutDemandLogging(() => findOpportunities({
        query: 'test stations on-site support',
        horizons: { open_now: false, coming_back: true, coming_soon: false },
        limit_per_horizon: 5,
      }));
      f = find.horizons.coming_back.items.find((i) => i.piid === award.piid);
      readByFind = !!f && (f.competition as { class?: string } | undefined)?.class !== 'unknown';
    }
    console.log(`attempt ${attempt}: award record read by get_expiring_contracts=${readByExpiring}, find_opportunities=${readByFind}`);
  }
  const fromExpiring = e
    ? { total_obligation: e.total_obligation, potential_total_value: e.potential_total_value, ceiling_basis: (e as { ceiling_basis?: string }).ceiling_basis }
    : null;
  console.log('get_expiring_contracts ->', JSON.stringify(fromExpiring));
  const fromFind = f
    ? { total_obligation: f.total_obligation, potential_total_value: f.potential_total_value, ceiling_basis: f.ceiling_basis, value_label: f.value_label }
    : null;
  console.log('find_opportunities (Coming back) ->', JSON.stringify(fromFind));

  server.close();
  // A row whose award record was never read is unknown by design (never a guess): not a pass, not a fail.
  if (!readByFind || !readByExpiring) {
    console.log(`RESULT UNVERIFIED: the award record was not read in time (find read=${readByFind}, expiring read=${readByExpiring}); rerun`);
    process.exit(3);
  }
  const ok = (v: typeof fromExpiring | typeof fromFind) =>
    !!v && v.potential_total_value === ceiling && v.ceiling_basis === 'award_record' && v.total_obligation === obligated;
  const pass = ok(fromExpiring) && ok(fromFind);
  console.log(pass ? 'RESULT PASS: both tools show the award record ceiling, labelled award_record' : 'RESULT FAIL: a tool did not show the award record ceiling');
  process.exit(pass ? 0 : 1);
})().catch((err) => { console.error(err); process.exit(2); });
