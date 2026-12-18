/**
 * Intelligence gate, multi-state questions ("VA, MD and DC"): the report tool measures one state at a time,
 * so the gate gathers each state separately and merges them here. Merging only combines what each state
 * returned (dedupe, sum, re-rank). It never adds a figure.
 */
import { mergeMaskedRecipients, type MarketReportResult } from '@/mcp/tools/market-report';

type Row = Record<string, unknown>;
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);

function sumBy(rows: Row[], key: (r: Row) => string, amountField: string, keep: number): Row[] {
  const m = new Map<string, Row>();
  for (const r of rows) {
    const k = key(r);
    if (!k) continue;
    const prev = m.get(k);
    m.set(k, prev ? { ...prev, [amountField]: num(prev[amountField]) + num(r[amountField]) } : { ...r });
  }
  return [...m.values()].sort((a, b) => num(b[amountField]) - num(a[amountField])).slice(0, keep);
}

function dedupe(rows: Row[], key: (r: Row) => string): Row[] {
  const seen = new Set<string>();
  return rows.filter((r) => {
    const k = key(r);
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

type SectionStatusEntry = NonNullable<MarketReportResult['_meta']['section_status']>[number];
const isMeasured = (status: string) => status === 'ok' || status === 'empty';

/**
 * One status per merged section, built from EVERY state's status (the merge used to keep the first state's).
 * Measured everywhere -> measured. Measured in some states only -> measured with a partial-lookup reason when
 * the merged rows exist, otherwise unknown (an unmeasured state may hold the rows we are missing, so no rows is
 * never zero). Measured nowhere -> the unmeasured status, failed first.
 */
function reconcileStatus(name: string, entries: Array<{ state: string; entry: SectionStatusEntry }>, mergedCount: number | null): SectionStatusEntry | null {
  if (!entries.length) return null;
  const measured = entries.filter((e) => isMeasured(e.entry.status));
  const unmeasured = entries.filter((e) => !isMeasured(e.entry.status));
  const required = entries.some((e) => e.entry.required);
  if (!unmeasured.length) {
    return { name, status: measured.some((e) => e.entry.status === 'ok') ? 'ok' : 'empty', required };
  }
  const worst = unmeasured.find((e) => e.entry.status === 'failed') || unmeasured.find((e) => e.entry.status === 'not_measured') || unmeasured[0];
  if (measured.length && mergedCount !== null && mergedCount > 0) {
    return {
      name,
      status: 'ok',
      required,
      reason: `Partial — the lookup did not complete for ${unmeasured.map((e) => e.state).join(', ')}; the count covers ${measured.map((e) => e.state).join(', ')} only and may be higher.`,
    };
  }
  return { name, status: worst.entry.status, required, ...(worst.entry.reason ? { reason: worst.entry.reason } : {}) };
}

export function mergeStateEvidence(results: MarketReportResult[], states: string[]): MarketReportResult {
  if (results.length === 1) return results[0];
  const ok = results.filter((r) => r._meta.publication_state !== 'measurement_failure');
  if (!ok.length) return results[0];
  const base = ok[0];
  const all = <T,>(f: (r: MarketReportResult) => T[] | undefined) => ok.flatMap((r) => f(r) || []);
  const s = (r: MarketReportResult) => r.sections as unknown as Record<string, { [k: string]: unknown } | unknown[] | null>;

  const recompetes = dedupe(all((r) => (r.sections.recompetes?.contracts as Row[]) || []), (r) => String(r.contract_id || ''));
  const forecasts = dedupe(all((r) => (r.sections.forecasts?.forecasts as Row[]) || []), (r) => String(r.forecast_id || r.id || r.title || ''));
  const topAgencies = sumBy(all((r) => r.sections.top_agencies as unknown as Row[]), (r) => String(r.name || ''), 'amount', 10);
  const contractors = sumBy(
    all((r) => ((s(r).competition as { contractors?: Row[] } | null)?.contractors) || []),
    (r) => String(r.recipient_uei || r.recipient_name || ''),
    'total_obligated',
    15,
  );
  const contactSets = ok.map((r) => s(r).contacts as { people?: Row[]; office_codes?: string[] } | null).filter(Boolean) as Array<{ people?: Row[]; office_codes?: string[] }>;
  const people = dedupe(contactSets.flatMap((c) => c.people || []), (p) => `${p.office_code}|${p.name}|${p.email}`);
  const contacts = contactSets.length
    ? { ...contactSets[0], people, office_codes: [...new Set(contactSets.flatMap((c) => c.office_codes || []))], total: people.length }
    : null;

  const basis = base.summary.total_market_basis as Record<string, unknown> | undefined;
  const mergedCount = (rowsLen: number, pick: (r: MarketReportResult) => number | null): number | null =>
    rowsLen > 0 ? rowsLen : ok.some((r) => pick(r) === null) ? null : 0;
  const recompetesCount = mergedCount(recompetes.length, (r) => r.summary.recompetes);
  const forecastsCount = mergedCount(forecasts.length, (r) => r.summary.forecasts);
  const agenciesCount = mergedCount(topAgencies.length, (r) => r.summary.buying_agencies);
  const contractorsCount = mergedCount(contractors.length, (r) => r.summary.top_contractors);
  const mergedCounts: Record<string, number | null> = {
    top_agencies: agenciesCount,
    competition: contractorsCount,
    recompetes: recompetesCount,
    forecasts: forecastsCount,
  };
  const stateOf = (r: MarketReportResult) => states[results.indexOf(r)] || 'one state';
  const mergedStatuses = (base._meta.section_status || []).map((first) => {
    if (!(first.name in mergedCounts)) return first;
    const entries = ok.flatMap((r) => {
      const entry = r._meta.section_status?.find((x) => x.name === first.name);
      return entry ? [{ state: stateOf(r), entry }] : [];
    });
    return reconcileStatus(first.name, entries, mergedCounts[first.name]) || first;
  });
  return {
    ...base,
    _meta: {
      ...base._meta,
      ...(base._meta.section_status ? { section_status: mergedStatuses } : {}),
      ...(ok.some((r) => r._meta.sections_failed) ? { sections_failed: [...new Set(ok.flatMap((r) => r._meta.sections_failed || []))] } : {}),
      ...(ok.some((r) => r._meta.sections_not_measured) ? { sections_not_measured: [...new Set(ok.flatMap((r) => r._meta.sections_not_measured || []))] } : {}),
    },
    summary: {
      ...base.summary,
      recompetes: recompetesCount,
      forecasts: forecastsCount,
      buying_agencies: agenciesCount,
      top_contractors: contractorsCount,
      contacts: people.length,
      ...(basis ? { total_market_basis: { ...basis, requested_state: states.join(', ') } } : {}),
    } as MarketReportResult['summary'],
    sections: {
      ...base.sections,
      top_agencies: topAgencies as unknown as MarketReportResult['sections']['top_agencies'],
      top_agencies_total: agenciesCount,
      competition: { contractors, count: contractorsCount, masked_recipients: mergeMaskedRecipients(ok.map((r) => r.sections.competition?.masked_recipients)) },
      recompetes: { ...base.sections.recompetes, contracts: recompetes, count: recompetesCount },
      forecasts: { forecasts, count: forecastsCount },
      contacts: contacts as unknown as MarketReportResult['sections']['contacts'],
    },
  };
}
