/**
 * Research-mode tool arguments under the harness: no industry code the customer did not type.
 *
 * The standard path already strips planner-chosen codes from find_opportunities (enforceFindArgs in
 * src/lib/chat/tool-selection.ts). The research loop ran the model's arguments unchanged, and the Ask Mindy
 * argument-building study (P9, docs/benchmarks/runs/2026-12-16/hf-p9-arguments/) counted 42 NAICS/PSC codes in
 * Haiku + harness tool calls that the customer never typed; 66 of 215 empty tool results were calls narrowed by
 * such codes. A code stays when the customer typed it (prefix either way, as enforceFindArgs does) or when it
 * appears in this conversation's evidence (an earlier answer or tool result, e.g. a company's registered NAICS or a
 * derive_company_keywords code). Everything else about the call is unchanged.
 */

const CODE_KEY = /^(naics|psc)(_?codes?)?$/i;
const NESTED = ['advanced', 'filters'];

function splitCodes(v: unknown): string[] | null {
  if (typeof v === 'number') return [String(v)];
  if (typeof v === 'string') return v.split(',').map((x) => x.trim()).filter(Boolean);
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  return null;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Whole-token match: "5617" is not found inside "561720" or "$56,170". */
function inEvidence(code: string, evidence: string): boolean {
  return new RegExp(`(?<![A-Za-z0-9$,.])${escapeRe(code)}(?![A-Za-z0-9])`, 'i').test(evidence);
}

export function dropUntypedCodes(
  input: Record<string, unknown>,
  customerTypedCodes: string[],
  evidence: string,
): { input: Record<string, unknown>; dropped: string[] } {
  const dropped: string[] = [];
  const keep = (code: string) =>
    customerTypedCodes.some((c) => c === code || c.startsWith(code) || code.startsWith(c)) || inEvidence(code, evidence);

  const clean = (obj: Record<string, unknown>): Record<string, unknown> => {
    let out = obj;
    for (const [k, v] of Object.entries(obj)) {
      if (!CODE_KEY.test(k) || v == null || v === '') continue;
      const vals = splitCodes(v);
      if (!vals) continue;
      const kept = vals.filter(keep);
      if (kept.length === vals.length) continue;
      for (const x of vals) if (!kept.includes(x)) dropped.push(`${k.toLowerCase().startsWith('psc') ? 'psc' : 'naics'}:${x}`);
      if (out === obj) out = { ...obj };
      if (!kept.length) delete out[k];
      else out[k] = Array.isArray(v) ? kept : typeof v === 'number' ? Number(kept[0]) : kept.join(',');
    }
    return out;
  };

  let next = clean(input);
  for (const n of NESTED) {
    const sub = next[n];
    if (!sub || typeof sub !== 'object' || Array.isArray(sub)) continue;
    const cleaned = clean(sub as Record<string, unknown>);
    if (cleaned === sub) continue;
    next = next === input ? { ...input } : next;
    if (Object.keys(cleaned).length) next[n] = cleaned;
    else delete next[n];
  }
  return { input: next, dropped };
}
