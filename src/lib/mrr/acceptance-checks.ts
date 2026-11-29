/**
 * MRR acceptance: deterministic checks over the RENDERED cells (what the Word document prints), one per defect class
 * fixed in #2672 (the ACC-Orlando report). Pure: the acceptance script (scripts/acceptance/mrr-acceptance.mts) runs the
 * generator and feeds the cells here; unit tests feed synthetic cells that reproduce each old defect.
 *
 *   §9  every award amount carries its label (obligated / current award amount / ceiling); no "lifetime" label;
 *       an order never prints as a bare PIID; no "not reported by USASpending" footnote
 *   §12 never "Not met" from an empty pool; a fully scored pool is never "a sample (N of N)"; §15 repeats §12
 *   §5  a retired (NAICS 2022 merged) code is shown as merged, with a title and a size standard, never "Unknown"
 *   §11 no developer / AI-host text; never "self-certified"
 *   all no data-freshness dates ("as of", "data through", "retrieved")
 */
import type { RenderedCell } from './grounding';
import { NAICS_2022_MERGES } from './naics-2022-crosswalk';

export interface MrrCheck { id: string; section: string; label: string; ok: boolean; detail?: unknown }

const HOST_TEXT = /certificationStatus|_ai_hint|_meta\b|how_to_use|key_caveats|\bthe host\b|\bnever say\b|\btool result|\bassess_market_depth\b|\bMCP\b/i;
const CAMEL = /\b[a-z]+[A-Z][a-z]+[A-Za-z]*\b/g;
const CAMEL_OK = new Set(['eCFR', 'iPhone', 'eBuy', 'eMASS']);
const FRESHNESS = /\b(as of|data through|retrieved|last (?:updated|refreshed)|current through)\b/i;

const byLabel = (cells: RenderedCell[], re: RegExp) => cells.filter((c) => re.test(c.label));
const firstNumber = (t: string): number | null => { const m = t.replace(/,/g, '').match(/\b(\d+)\b/); return m ? Number(m[1]) : null; };

export function checkMrrCells(cells: RenderedCell[]): MrrCheck[] {
  const out: MrrCheck[] = [];
  const add = (id: string, section: string, label: string, bad: unknown[]) => out.push({ id, section, label, ok: bad.length === 0, ...(bad.length ? { detail: bad.slice(0, 10) } : {}) });

  // ---- §9 procurement history
  const amounts = byLabel(cells, /^§9 Award \d+ amount$/).filter((c) => c.state === 'value');
  add('s9-amount-labels', '§9', 'every award amount carries its label (obligated / current award amount / ceiling)',
    amounts.filter((c) => !/\b(obligated|current award amount|ceiling)\b/i.test(c.text)).map((c) => `${c.label}: ${c.text}`));
  add('s9-no-lifetime', '§9', 'no amount is labelled "lifetime" (the old ceiling-as-obligations label)',
    byLabel(cells, /^§9 /).filter((c) => /\blifetime\b/i.test(c.text)).map((c) => `${c.label}: ${c.text}`));
  add('s9-order-parent', '§9', 'an order never prints as a bare PIID (it shows "order under <vehicle>")',
    byLabel(cells, /^§9 Award \d+ contract number$/).filter((c) => c.state === 'value' && /^[A-Z0-9]{1,6}$/i.test(c.text.trim())).map((c) => `${c.label}: ${c.text}`));
  add('s9-no-not-reported-footnote', '§9', 'no "not reported by USASpending" claim for warehouse gaps',
    byLabel(cells, /^§9 /).filter((c) => /not reported by usa ?spending/i.test(c.text)).map((c) => `${c.label}: ${c.text}`));

  // ---- §12 / §15 Rule of Two
  const det = cells.find((c) => c.label === '§12 Rule of Two determination');
  const counted = cells.find((c) => c.label === '§12 Capable small-business parent companies counted');
  const countedN = counted && counted.state !== 'unknown' && counted.state !== 'degraded' ? firstNumber(counted.text) : null;
  const notMet = !!det && /\bnot met\b/i.test(det.text);
  add('s12-no-not-met-from-empty-pool', '§12', 'never "Not met" from an empty or unknown supplier pool',
    notMet && (countedN === null || countedN === 0) ? [{ determination: det!.text, counted: counted?.text ?? null }] : []);
  add('s12-no-full-sample', '§12/§15', 'a fully scored pool is never called "a sample (N of N)"',
    cells.filter((c) => { const m = c.text.match(/sample \((\d+) of (\d+)\)/i); return !!m && m[1] === m[2]; }).map((c) => `${c.label}: ${c.text}`));
  add('s15-repeats-s12', '§15', '§15 never says "not met" when §12 does not',
    notMet ? [] : byLabel(cells, /^§15 /).filter((c) => /\bnot met\b/i.test(c.text)).map((c) => `${c.label}: ${c.text}`));

  // ---- §5 taxonomy
  const naicsCell = cells.find((c) => c.label === '§5 Primary NAICS');
  const code = naicsCell?.text.match(/\b(\d{6})\b/)?.[1] ?? null;
  if (code && NAICS_2022_MERGES[code]) {
    const s5 = byLabel(cells, /^§5 /);
    const merged = s5.some((c) => new RegExp(`${code}[^.]*merged into ${NAICS_2022_MERGES[code]}`).test(c.text));
    const desc = cells.find((c) => c.label === '§5 NAICS description');
    const size = cells.find((c) => c.label === '§5 SBA size standard');
    add('s5-retired-naics', '§5', `retired NAICS ${code} is shown as merged into ${NAICS_2022_MERGES[code]}, with a title and a size standard`, [
      ...(merged ? [] : ['no "merged into" note']),
      ...(desc && desc.state !== 'unknown' && !/^unknown/i.test(desc.text) ? [] : [`description: ${desc?.text ?? 'missing'}`]),
      ...(size && size.state !== 'unknown' ? [] : [`size standard: ${size?.text ?? 'missing'}`]),
    ]);
  } else {
    add('s5-retired-naics', '§5', 'primary NAICS is a current code (no retired-code handling needed)', []);
  }

  // ---- §11 (and §12/§15) customer wording
  const wording = byLabel(cells, /^§1[125] /);
  add('s11-no-host-text', '§11', 'no developer or AI-host text in the customer document',
    wording.filter((c) => HOST_TEXT.test(c.text) || [...c.text.matchAll(CAMEL)].some((m) => !CAMEL_OK.has(m[0]))).map((c) => `${c.label}: ${c.text.slice(0, 160)}`));
  add('s11-no-self-certified', '§11', 'never "self-certified" (one wording: listed in SAM; SBA certification not confirmed here)',
    cells.filter((c) => /self[- ]?certif/i.test(c.text)).map((c) => `${c.label}: ${c.text.slice(0, 160)}`));

  // ---- all sections: no data-freshness dates
  add('no-freshness-dates', 'all', 'no data-freshness dates ("as of", "data through", "retrieved")',
    cells.filter((c) => FRESHNESS.test(c.text)).map((c) => `${c.label}: ${c.text.slice(0, 160)}`));

  return out;
}
