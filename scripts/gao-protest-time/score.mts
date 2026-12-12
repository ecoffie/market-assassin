/**
 * Study 5 v2 step 3: apply the registered decision rules (decide.ts) to every protest and write the results.
 * Reads identified-<pass>.json + history-<pass>.json (v2, or v2b with --pass b); runs the bridge-award search on public USAspending (cached).
 *
 *   NODE_USE_ENV_PROXY=1 npx tsx scripts/gao-protest-time/score.mts
 *
 * Writes docs/research/gao-protest-time/cases-v2.csv (all 100 rows, each with outcome + reason) and score-v2.json
 * (the headline counts cited by findings.md).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cachedPost, nameMatches } from './usaspending';
import { DAY, decide, type Bridge, type Decision } from './decide';

const ROOT = resolve(import.meta.dirname, '..', '..');
// --pass b = protocol v2 amendment 1 (second registered pass): reads identified-v2b.json, writes *-v2b outputs.
const PASS = process.argv.includes('--pass') ? process.argv[process.argv.indexOf('--pass') + 1] : '';
const SUF = PASS === 'b' ? 'v2b' : PASS === 'c' ? 'v2c' : 'v2';
const STUDY = join(ROOT, 'docs', 'research', 'gao-protest-time');
const norm = (p: string) => p.toUpperCase().replace(/[^A-Z0-9]/g, '');
const t = (s: string) => Date.parse(`${s.slice(0, 10)}T00:00:00Z`);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const BRIDGE_WORDS = /\b(BRIDGE|EXTENSION|EXTEND|INTERIM|CONTINUATION|CONTINUITY|STOP-?GAP)\b/i;
const NOT_COMPETED = /NOT COMPETED|NOT AVAILABLE FOR COMPETITION/i;

/** Protocol: a new award to the same recipient from the same office, starting within 60 days of E0, signed in W, that is a bridge. */
async function findBridge(row: any, e0: string, windowEnd: string): Promise<{ ok: boolean; bridge: Bridge | null; note: string }> {
  const office = norm(row.award.piid).slice(0, 6);
  const j = await cachedPost('/search/spending_by_award/', {
    filters: { recipient_search_text: [row.award.recipient], award_type_codes: ['A', 'B', 'C', 'D'], time_period: [{ start_date: iso(t(e0) - 60 * DAY), end_date: iso(t(e0) + 60 * DAY) }] },
    fields: ['Award ID', 'Recipient Name', 'Start Date', 'End Date', 'Description', 'generated_internal_id'], limit: 100, page: 1,
  });
  if (j._error) return { ok: false, bridge: null, note: `bridge search failed (${j._error})` };
  if (j.page_metadata?.hasNext) return { ok: false, bridge: null, note: 'bridge search capped at 100 results' };
  const F = t(row.F), W = t(windowEnd), E0 = t(e0);
  const cands = (j.results ?? []).filter((r: any) => norm(r['Award ID']) !== norm(row.award.piid) && norm(r['Award ID']).startsWith(office)
    && nameMatches(row.award.recipient, r['Recipient Name'] ?? '') && r['Start Date'] && Math.abs(t(r['Start Date']) - E0) <= 60 * DAY
    && t(r['Start Date']) >= F && t(r['Start Date']) <= W);
  for (const c of cands) {
    let bridge = BRIDGE_WORDS.test(c.Description ?? '');
    if (!bridge && c['End Date'] && t(c['End Date']) - t(c['Start Date']) <= 366 * DAY) {
      const detail = await fetch(`https://api.usaspending.gov/api/v2/awards/${encodeURIComponent(c.generated_internal_id)}/`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      if (!detail) return { ok: false, bridge: null, note: `award detail failed for candidate ${c['Award ID']}` };
      bridge = NOT_COMPETED.test(detail?.latest_transaction_contract_data?.extent_competed_description ?? '');
    }
    if (bridge) return { ok: true, bridge: { piid: c['Award ID'], start: c['Start Date'], end: c['End Date'] }, note: `bridge award ${c['Award ID']}` };
  }
  return { ok: true, bridge: null, note: cands.length ? `${cands.length} same-office award(s) near E0, none a bridge` : 'no same-office award near E0' };
}

async function main() {
  const ident = JSON.parse(readFileSync(join(STUDY, `identified-${SUF}.json`), 'utf8')).rows as any[];
  const hist = JSON.parse(readFileSync(join(STUDY, `history-${SUF}.json`), 'utf8')) as Record<string, any>;
  const rows: any[] = [];
  for (const r of ident) {
    let d: Decision & { bridge_note?: string };
    if (!r.award) d = { outcome: 'UNDECIDABLE', reason: r.rule === 'ambiguous' ? r.reason : `no incumbent identified: ${r.reason}`, e0: null, windowEnd: iso(t(r.D) + 180 * DAY), types: [], monthsAdded: null, optionOnly: false };
    else {
      const h = hist[r.award.generated_id] ?? { complete: false, reason: 'history not fetched', actions: [] };
      const first = decide({ filing: r.F, decision: r.D, actions: h.actions, historyComplete: h.complete, bridge: null, bridgeSearchOk: true });
      if (first.outcome === 'NO' || (first.outcome === 'YES' && first.e0)) {
        // The bridge search only changes NO -> YES (or adds the bridge type); it runs whenever E0 is known and the case is at risk.
        const b = await findBridge(r, first.e0!, first.windowEnd);
        d = { ...decide({ filing: r.F, decision: r.D, actions: h.actions, historyComplete: h.complete, bridge: b.bridge, bridgeSearchOk: b.ok }), bridge_note: b.note };
      } else d = { ...first, reason: first.outcome === 'UNDECIDABLE' && !h.complete ? `history: ${h.reason}` : first.reason };
    }
    rows.push({ ...r, gao_outcome: r.outcome, ...d, result: d.outcome });
    process.stdout.write(d.outcome[0]);
  }
  const head = ['b_number', 'gao_outcome', 'protester', 'D', 'F', 'F_source', 'rule', 'piid', 'e0', 'window_end', 'result', 'types', 'option_only', 'months_added', 'reason', 'bridge_note', 'source_url'];
  const q = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [head.join(',')];
  for (const r of rows) lines.push([r.b_number, r.gao_outcome, r.protester, r.D, r.F, r.F_source, r.rule, r.award?.piid ?? '', r.e0 ?? '', r.windowEnd, r.result, r.types.join('|'), r.optionOnly, r.monthsAdded ?? '', r.reason, r.bridge_note ?? '',
    r.award?.generated_id ? `https://www.usaspending.gov/award/${r.award.generated_id}` : ''].map(q).join(','));
  writeFileSync(join(STUDY, `cases-${SUF}.csv`), lines.join('\n') + '\n');

  const by = (f: (x: any) => boolean) => rows.filter(f).length;
  const yes = rows.filter((x) => x.result === 'YES'), no = rows.filter((x) => x.result === 'NO');
  const nonOptYes = yes.filter((x) => !x.optionOnly);
  const med = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
  const undecReasons: Record<string, number> = {};
  for (const x of rows.filter((x) => x.result === 'UNDECIDABLE')) { const k = x.reason.replace(/:.*$/, '').replace(/ \d.*$/, ''); undecReasons[k] = (undecReasons[k] ?? 0) + 1; }
  const score = {
    protocol: PASS === 'c' ? 'protocol-v2.md + amendments 1-2 (third registered pass)' : PASS === 'b' ? 'protocol-v2.md + protocol-v2-amendment-1.md (second registered pass)' : 'docs/research/gao-protest-time/protocol-v2.md', built_at: new Date().toISOString(), population: rows.length,
    identified: { office: by((x) => x.rule === 'office'), pilot: by((x) => x.rule === 'pilot'), bq_solicitation_link: by((x) => x.rule === 'bq'), sam_award_notice: by((x) => x.rule === 'sam'), ambiguous: by((x) => x.rule === 'ambiguous'), none: by((x) => x.rule === 'none') },
    results: { YES: yes.length, NO: no.length, NOT_AT_RISK: by((x) => x.result === 'NOT_AT_RISK'), UNDECIDABLE: by((x) => x.result === 'UNDECIDABLE') },
    decidable: yes.length + no.length, target_met: yes.length + no.length >= 50,
    rate_any_extension: yes.length + no.length ? yes.length / (yes.length + no.length) : null,
    rate_excluding_option_only: nonOptYes.length + no.length ? nonOptYes.length / (nonOptYes.length + no.length) : null,
    yes_by_type: { option: by((x) => x.result === 'YES' && x.types.includes('option')), extension_mod: by((x) => x.result === 'YES' && x.types.includes('extension_mod')), bridge: by((x) => x.result === 'YES' && x.types.includes('bridge')), option_only: yes.length - nonOptYes.length },
    months_added: { n: yes.filter((x) => x.monthsAdded != null).length, median: med(yes.map((x) => x.monthsAdded).filter((x) => x != null)), min: Math.min(...yes.map((x) => x.monthsAdded ?? Infinity)), max: Math.max(...yes.map((x) => x.monthsAdded ?? -Infinity)) },
    by_gao_outcome: Object.fromEntries(['denied', 'sustained', 'dismissed'].map((o) => [o, { YES: by((x) => x.gao_outcome === o && x.result === 'YES'), NO: by((x) => x.gao_outcome === o && x.result === 'NO'), NOT_AT_RISK: by((x) => x.gao_outcome === o && x.result === 'NOT_AT_RISK'), UNDECIDABLE: by((x) => x.gao_outcome === o && x.result === 'UNDECIDABLE') }])),
    undecidable_reasons: undecReasons,
    // Second registered pass reported on its own: never blended into the first pass's result.
    by_pass: PASS === 'b' || PASS === 'c' ? Object.fromEntries((PASS === 'c' ? ['v2', 'v2b', 'v2c'] : ['v2', 'v2b']).map((ps) => [ps, { cases: by((x) => x.pass === ps), YES: by((x) => x.pass === ps && x.result === 'YES'), NO: by((x) => x.pass === ps && x.result === 'NO'), NOT_AT_RISK: by((x) => x.pass === ps && x.result === 'NOT_AT_RISK'), UNDECIDABLE: by((x) => x.pass === ps && x.result === 'UNDECIDABLE') }])) : undefined,
  };
  writeFileSync(join(STUDY, `score-${SUF}.json`), JSON.stringify(score, null, 1) + '\n');
  console.log(`\n${JSON.stringify(score, null, 1)}`);
}
await main();
