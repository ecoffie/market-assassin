/**
 * Same-evidence test (Eric 2026-12-20: "Haiku and Fable get identical evidence and their recommendations are
 * compared"). Separates the reasoning gap from the search gap: both models write the plan from ONE pooled evidence set,
 * with no tools, so any difference left is how they turn evidence into a decision.
 *
 * The pool is every successful tool result from both arms' saved traces for one question and run, deduplicated by
 * tool + arguments + result, in a fixed order (tool name, then arguments, then result), so it is identical for every
 * arm and every rerun. Each result is cut at a per-result cap and the pool at a total cap; a cut is recorded and the
 * same cut text is what every arm and the judge see.
 */
import { createHash } from 'node:crypto';

export type SavedCall = { tool: string; args?: unknown; tool_error?: boolean; result_excerpt?: string; truncated?: boolean };
export type PooledCall = { tool: string; args: unknown; result_excerpt: string; truncated: boolean; from: string[] };

export const PER_RESULT_CHARS = 12_000;
export const TOTAL_CHARS = 300_000;

const stable = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
};

/**
 * Pools the successful calls of several arms. `sources` maps an arm name to its saved calls. A failed call is never
 * evidence. The same call returning the same result in two arms is kept once, with both arms in `from`.
 */
export function poolEvidence(sources: Record<string, SavedCall[]>, caps = { perResult: PER_RESULT_CHARS, total: TOTAL_CHARS }): { calls: PooledCall[]; cut: number; dropped: number } {
  const byKey = new Map<string, PooledCall & { key: string }>();
  for (const arm of Object.keys(sources).sort()) {
    for (const c of sources[arm] ?? []) {
      if (c.tool_error || !c.tool) continue;
      const text = String(c.result_excerpt ?? '');
      if (!text.trim()) continue;
      const key = `${c.tool}\u0000${stable(c.args ?? {})}\u0000${text}`;
      const cur = byKey.get(key);
      if (cur) { if (!cur.from.includes(arm)) cur.from.push(arm); continue; }
      byKey.set(key, { key, tool: c.tool, args: c.args ?? {}, result_excerpt: text, truncated: !!c.truncated, from: [arm] });
    }
  }
  // Calls every arm made come first, so a total cap drops one arm's extras before shared evidence, never by tool name
  // alone (Neon review of #3534); then the fixed key order.
  const sorted = [...byKey.values()].sort((a, b) => (b.from.length - a.from.length) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const calls: PooledCall[] = [];
  let used = 0, cut = 0, dropped = 0;
  for (const { key: _k, ...c } of sorted) {
    if (used >= caps.total) { dropped++; continue; }
    const room = Math.min(caps.perResult, caps.total - used);
    const over = c.result_excerpt.length > room;
    if (over) cut++;
    const text = over ? c.result_excerpt.slice(0, room) : c.result_excerpt;
    used += text.length;
    calls.push({ ...c, result_excerpt: text, truncated: c.truncated || over });
  }
  return { calls, cut, dropped };
}

/** A fingerprint of everything a writer is given for one answer, so a resumed run never mixes two evidence pools. */
export function writerInputsSha256(parts: { system: string; user: string; model: string; effort: string; ledger: boolean }): string {
  return createHash('sha256').update(stable(parts)).digest('hex');
}

/** The evidence as the writer sees it: numbered, with the tool and its arguments, then the result. */
export function renderEvidence(calls: PooledCall[]): string {
  return calls.map((c, i) => `### [${i + 1}] ${c.tool} ${stable(c.args)}${c.truncated ? ' (result cut short)' : ''}\n${c.result_excerpt}`).join('\n\n');
}

export const NO_TOOLS_NOTE = 'This turn has no tools. The research for this question is already done: every Mindy tool result gathered for it is below. Write the answer from these results only. Treat them exactly as tool results (cite them, ground every name, figure, date and contact in them). Do not say that you searched or could not search. A record that appears only in a list (no detail result for it) may still be recommended or cited; say what about it is not yet verified.';

export function sameEvidenceUserMessage(question: string, attachment: string, calls: PooledCall[]): string {
  return [
    `${question}${attachment}`,
    '',
    '--- MINDY TOOL RESULTS ---',
    renderEvidence(calls),
    '--- END TOOL RESULTS ---',
  ].join('\n');
}
