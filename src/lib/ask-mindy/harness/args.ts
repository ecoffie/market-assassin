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
  // Tools accept comma- or space-separated lists (search_contractors / searchRecipients split both).
  if (typeof v === 'string') return v.split(/[\s,]+/).filter(Boolean);
  if (Array.isArray(v)) return v.flatMap((x) => String(x).split(/[\s,]+/)).filter(Boolean);
  return null;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Whole-token match: "5617" is not found inside "561720", "$5617" or "$56,170". A comma is a list delimiter
 * ("PSC R408,R499") except inside a money figure or a thousands group ("1,234,567" never yields 234).
 */
function inEvidence(code: string, evidence: string): boolean {
  const re = new RegExp(`(?<![A-Za-z0-9$.])${escapeRe(code)}(?![A-Za-z0-9])`, 'gi');
  for (let m = re.exec(evidence); m; m = re.exec(evidence)) {
    const before = evidence.slice(Math.max(0, m.index - 24), m.index);
    if (/\$[\d,]*$/.test(before)) continue;
    if (/^\d{3}$/.test(code) && /\d,$/.test(before)) continue;
    return true;
  }
  return false;
}

/** Codes the customer typed, kept per code system: a NAICS prefix never authorizes a PSC code (Codex P2). */
export interface TypedCodes { naics: string[]; psc: string[] }

/**
 * NAICS/PSC codes the customer typed after the word NAICS or PSC, including prefixes ("NAICS 5617", "PSC R6",
 * "PSC DA"): interpretCapabilityNaics returns six-digit NAICS codes only, and tools such as get_buying_offices match
 * PSC prefixes, letter-only ones included (normalizePscPrefixes). A list ends at the first token that is not a code,
 * and a letter-only token counts only when typed in capitals, so "PSC DA in Georgia" reads DA and stops at "in".
 */
export function customerTypedCodes(text: string): TypedCodes {
  const out: TypedCodes = { naics: [], psc: [] };
  // Each marker is read on its own, so "NAICS 56 and PSC R6" keeps both lists (Codex P2).
  const marker = /\b(naics|psc)\b(?:\s*codes?)?\s*[:#(]?\s*/gi;
  // A code may end at punctuation ("under PSC R6?", "NAICS 5617."); the list ends there too (Codex P2).
  const token = /([A-Za-z0-9]+)(\s*(?:,|\/|\band\b|\bor\b)\s*|\s+|(?=[?!;:)\]'"]|\.(?!\w))|$)/y;
  for (let m = marker.exec(text); m; m = marker.exec(text)) {
    const list = m[1].toLowerCase() === 'psc' ? out.psc : out.naics;
    token.lastIndex = marker.lastIndex;
    for (let t = token.exec(text); t; t = token.exec(text)) {
      const raw = t[1];
      const c = raw.toUpperCase();
      if (/^(NAICS|PSC|CODES?)$/.test(c)) break;
      // NAICS: 2-6 digits. PSC: a letter category or prefix (R, DA, R6, R699, DA01) or a 2-4 digit product code/prefix.
      const ok = list === out.psc
        ? (/^[A-Z][A-Z0-9]{0,3}$/.test(c) && (/\d/.test(c) || raw === c)) || /^\d{2,4}$/.test(c)
        : /^\d{2,6}$/.test(c);
      if (!ok) break;
      if (!list.includes(c)) list.push(c);
      if (!t[2]) break;
    }
  }
  return out;
}

export function dropUntypedCodes(
  input: Record<string, unknown>,
  typed: TypedCodes,
  evidence: string,
): { input: Record<string, unknown>; dropped: string[] } {
  const dropped: string[] = [];
  // Tools upper-case PSC arguments (normalizePscPrefixes), so 'r699' is the same code as R699 (Codex P2).
  const keep = (system: 'naics' | 'psc', raw: string) => {
    const code = raw.toUpperCase();
    return typed[system].some((c) => c === code || c.startsWith(code) || code.startsWith(c)) || inEvidence(code, evidence);
  };

  const clean = (obj: Record<string, unknown>): Record<string, unknown> => {
    let out = obj;
    for (const [k, v] of Object.entries(obj)) {
      if (!CODE_KEY.test(k) || v == null || v === '') continue;
      const vals = splitCodes(v);
      if (!vals) continue;
      const system = k.toLowerCase().startsWith('psc') ? 'psc' : 'naics';
      const kept = vals.filter((x) => keep(system, x));
      if (kept.length === vals.length) continue;
      for (const x of vals) if (!kept.includes(x)) dropped.push(`${system}:${x}`);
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
