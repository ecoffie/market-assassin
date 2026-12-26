/** An in-memory `recompete_opportunities` for award tests: the one table the single-award read uses. */
export type AwardRow = Record<string, unknown>;

export const awardTable = {
  rows: [] as AwardRow[],
  /** Set to make every read fail. */
  error: null as null | { message: string },
  /** One entry per read: the equality filter used, or 'copy-date' for the freshness read. */
  reads: [] as string[],
  reset(rows: AwardRow[] = []) { this.rows = rows; this.error = null; this.reads = []; },
};

export function fakeReadClient() {
  return {
    from(table: string) {
      if (table !== 'recompete_opportunities') throw new Error(`unexpected table ${table}`);
      let rows = [...awardTable.rows];
      let label = 'copy-date';
      let max = Infinity;
      const q = {
        select: () => q,
        eq: (col: string, v: unknown) => { label = `${col}=${v}`; rows = rows.filter((r) => r[col] === v); return q; },
        order: (col: string, o?: { ascending?: boolean }) => {
          rows.sort((a, b) => String(a[col] ?? '').localeCompare(String(b[col] ?? '')) * (o?.ascending === false ? -1 : 1));
          return q;
        },
        limit: (n: number) => { max = n; return q; },
        abortSignal: async (s: AbortSignal) => {
          if (!(s instanceof AbortSignal)) throw new Error('the read must be time-boxed');
          awardTable.reads.push(label);
          return awardTable.error ? { data: null, error: awardTable.error } : { data: rows.slice(0, max), error: null };
        },
      };
      return q;
    },
  };
}

/** A stored row in production column shape. */
export const awardRow = (over: AwardRow = {}): AwardRow => ({
  contract_id: 'CONT_AWD_36C24823P1623_3600_-NONE-_-NONE-', piid: '36C24823P1623',
  incumbent_name: 'CITADEL FEDERAL SOLUTIONS LLC', incumbent_uei: 'CITADELUEI01',
  awarding_agency: 'Department of Veterans Affairs', awarding_sub_agency: 'Department of Veterans Affairs', awarding_office: '248-NETWORK CONTRACT OFFICE 8 (36C248)',
  naics_code: '561720', naics_description: 'Janitorial Services', psc_code: 'S201', psc_description: 'HOUSEKEEPING- CUSTODIAL JANITORIAL',
  description: 'JANITORIAL SERVICES', total_obligation: 4307059.84, potential_total_value: 5000000,
  period_of_performance_start: '2023-09-01', period_of_performance_current_end: '2027-08-31',
  place_of_performance_city: null, place_of_performance_state: 'FL', set_aside_type: null, set_aside_enriched: null,
  contract_type: null, quality_flag: null, last_synced_at: '2026-12-08T09:20:00+00:00', ...over,
});

/** USAspending award-search rows (the shared-PIID fixture) as the ingest stores them. */
export const storedFromSearch = (rows: Array<Record<string, unknown>>): AwardRow[] => rows.map((r) => awardRow({
  contract_id: r.generated_internal_id, piid: r['Award ID'], incumbent_name: r['Recipient Name'], incumbent_uei: r['Recipient UEI'],
  awarding_agency: r['Awarding Agency'], awarding_sub_agency: r['Awarding Sub Agency'], description: r.Description ?? null,
  total_obligation: r['Award Amount'], potential_total_value: null,
  period_of_performance_start: r['Start Date'] ?? null, period_of_performance_current_end: r['End Date'] ?? null,
}));
