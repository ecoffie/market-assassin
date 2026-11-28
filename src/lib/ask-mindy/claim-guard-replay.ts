/**
 * Replay the post-answer claim check over saved turns (read-only), to measure how often the customer-visible
 * "Correction to the answer below" lead would fire before it ships (Agent 4, 2026-11-28). Input turns come from
 * exported transcripts: { id?, answer | text | final, evidence | tool_results | results, today? }.
 */
import { checkClaims, type ClaimIssue } from './claim-guard';

export interface ReplayTurn { id: string; answer: string; evidence: string[]; today: string }
export interface ReplayResult {
  turns: number;
  turnsFlagged: number;
  byKind: Record<string, number>;
  hits: Array<{ id: string; kind: ClaimIssue['kind']; contract?: string; correction: string; sentence: string }>;
}

const asString = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v ?? ''));

/** Normalise one exported record; null when it has no answer. */
export function toTurn(raw: unknown, fallbackId: string, defaultToday: string): ReplayTurn | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const answer = [r.answer, r.text, r.final].find((x) => typeof x === 'string' && x.trim()) as string | undefined;
  if (!answer) return null;
  const ev = [r.evidence, r.tool_results, r.results].find(Array.isArray) as unknown[] | undefined;
  return {
    id: typeof r.id === 'string' ? r.id : fallbackId,
    answer,
    evidence: (ev ?? []).map(asString),
    today: typeof r.today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.today) ? r.today : defaultToday,
  };
}

/** The sentence of the answer that carries a hit (the contract id when there is one), for the report. */
function sentenceFor(answer: string, contract?: string): string {
  const sents = answer.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  const hit = contract ? sents.find((s) => s.toUpperCase().includes(contract)) : undefined;
  return (hit ?? '').slice(0, 300);
}

export function replayClaims(turns: ReplayTurn[]): ReplayResult {
  const out: ReplayResult = { turns: turns.length, turnsFlagged: 0, byKind: {}, hits: [] };
  for (const t of turns) {
    const issues = checkClaims(t.answer, t.evidence, t.today);
    if (issues.length) out.turnsFlagged += 1;
    for (const i of issues) {
      out.byKind[i.kind] = (out.byKind[i.kind] ?? 0) + 1;
      out.hits.push({ id: t.id, kind: i.kind, ...(i.id ? { contract: i.id } : {}), correction: i.correction, sentence: sentenceFor(t.answer, i.id) });
    }
  }
  return out;
}
