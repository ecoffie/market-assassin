/**
 * Post-answer claim check (production recheck 2026-11-28 on 0d711b5a). Prompt rules did not hold, so these claims are
 * checked in code against THIS turn's tool results, in the figure-grounding pattern:
 *
 *   T1  "set aside for <group>" / "counts toward your <group> share" about a contract whose record shows a different
 *       set-aside (G1: "The jobs I'm pointing you to were set aside for SDVOSBs" for 36C24827C0008 / C0007, which are
 *       NO SET ASIDE USED). "SBA-certified" when no tool result shows an SBA certification.
 *   T2  A coverage claim that contradicts the rows ("every one reported a count" next to "not established").
 *   T4  A firm presented as the CURRENT holder of a contract whose end date is before today (G6: ended 2024-08-31).
 *
 * Field names (Agent 3): set_aside_type / set_aside_reported / competition.set_aside_reported;
 * period_of_performance_current_end_record (preferred) / period_of_performance_current_end; contract ids piid,
 * contract_id, award_id, notice_id; lookup_sam_entity certification_status[].basis = sam_sba_certification_list.
 */

type Env = Record<string, string | undefined>;

/**
 * Beta gate (Agent 4 / Claude Local, 2026-11-28): the chat log keeps no tool results, so the firing rate cannot be
 * replayed. The check runs only for allowlisted users (ASK_MINDY_CLAIM_GUARD='true' + ASK_MINDY_CLAIM_GUARD_ALLOWLIST,
 * default off), and every firing is written to the turn trace so the rate can be read before it goes wider.
 */
export function claimGuardEnabledFor(email: string | null | undefined, env: Env = process.env): boolean {
  if (env.ASK_MINDY_CLAIM_GUARD !== 'true' || !email) return false;
  const list = (env.ASK_MINDY_CLAIM_GUARD_ALLOWLIST || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return list.includes('*') || list.includes(email.trim().toLowerCase());
}

export type SetAsideGroup = 'SDVOSB' | 'VOSB' | 'WOSB' | 'EDWOSB' | '8(a)' | 'HUBZone' | 'small business';

export interface ContractFacts {
  /** Every set-aside value seen for this id, as reported (uppercased). Empty = none reported. */
  setAsides: string[];
  /** Latest known end date (YYYY-MM-DD) for the current period. */
  end: string | null;
}

export interface ClaimIssue {
  kind: 'set_aside_mismatch' | 'share_claim_mismatch' | 'sba_certified_unsupported' | 'coverage_contradiction' | 'ended_contract_as_current';
  /** The id the claim is about, when one is cited. */
  id?: string;
  /** One plain sentence: what the record shows. Used in the rewrite note and the correction line. */
  correction: string;
  /** The answer's own words that fired (trimmed), for the trace. */
  sentence?: string;
}

const ID_KEYS = ['piid', 'contract_id', 'award_id', 'award_id_piid', 'notice_id', 'solicitation_number', 'contract_number'];
const SET_ASIDE_KEYS = ['set_aside_type', 'set_aside_reported', 'set_aside', 'type_of_set_aside', 'setAside'];
const END_KEYS = ['period_of_performance_current_end_record', 'period_of_performance_current_end', 'current_end_date', 'end_date', 'pop_end'];

/** Contract-like ids in text: PIIDs and solicitation numbers (9 to 20 chars, at least 4 digits and 1 letter). */
export function idsIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.toUpperCase().matchAll(/\b[A-Z0-9][A-Z0-9-]{8,19}\b/g)) {
    const id = m[0];
    if ((id.match(/\d/g) || []).length >= 4 && /[A-Z]/.test(id)) out.add(id);
  }
  return [...out];
}

function collect(node: unknown, out: Map<string, ContractFacts>): void {
  if (Array.isArray(node)) { for (const x of node) collect(x, out); return; }
  if (!node || typeof node !== 'object') return;
  const o = node as Record<string, unknown>;
  const ids = ID_KEYS.map((k) => o[k]).filter((v): v is string => typeof v === 'string' && v.trim().length >= 6).map((v) => v.trim().toUpperCase());
  if (ids.length) {
    const comp = (o.competition && typeof o.competition === 'object' ? o.competition : {}) as Record<string, unknown>;
    const asides = [...SET_ASIDE_KEYS.map((k) => o[k]), comp.set_aside_reported, comp.set_aside]
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim().toUpperCase());
    const end = END_KEYS.map((k) => o[k]).find((v): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v));
    for (const id of ids) {
      const f = out.get(id) ?? { setAsides: [], end: null };
      for (const a of asides) if (!f.setAsides.includes(a)) f.setAsides.push(a);
      if (end) { const d = end.slice(0, 10); if (!f.end || d > f.end) f.end = d; }
      out.set(id, f);
    }
  }
  for (const v of Object.values(o)) if (v && typeof v === 'object') collect(v, out);
}

/** Contract facts from this turn's tool results (JSON strings; anything unparseable is skipped). */
export function contractFactsFrom(evidence: string[]): Map<string, ContractFacts> {
  const out = new Map<string, ContractFacts>();
  for (const e of evidence) {
    if (typeof e !== 'string' || !e.trim()) continue;
    const t = e.trim();
    if (t[0] !== '{' && t[0] !== '[') continue;
    try { collect(JSON.parse(t), out); } catch { /* not JSON: no structured facts */ }
  }
  return out;
}

const GROUP_PATTERNS: Array<[SetAsideGroup, RegExp]> = [
  ['EDWOSB', /\bEDWOSBs?\b|economically disadvantaged wom[ae]n/i],
  ['WOSB', /\bWOSBs?\b|wom[ae]n[- ]owned/i],
  ['SDVOSB', /\bSDVOSB(?:C|s)?\b|service[- ]disabled/i],
  ['VOSB', /\bVOSBs?\b|veteran[- ]owned/i],
  ['8(a)', /\b8\s*\(?a\)?/i],
  ['HUBZone', /\bHUB\s*Zone\b|\bHZC?\b/i],
  ['small business', /\bsmall business\b|\bSBA\b|\bSBP\b|SB-TOTAL|TOTAL SMALL BUSINESS/i],
];

/** The group a reported set-aside value is for; null for "no set-aside" or unknown. */
export function groupOfRecord(value: string): SetAsideGroup | 'none' | null {
  const v = value.toUpperCase();
  if (/NO SET ?ASIDE|NONE|FULL AND OPEN|UNRESTRICTED|NOT SET ASIDE/.test(v)) return 'none';
  for (const [g, re] of GROUP_PATTERNS) if (re.test(v)) return g;
  return null;
}

function groupInClaim(s: string): SetAsideGroup | null {
  for (const [g, re] of GROUP_PATTERNS) if (re.test(s)) return g;
  return null;
}

/** Does a record set-aside satisfy a claimed group? SDVOSB counts for VOSB claims; WOSB/EDWOSB pair the same way. */
function satisfies(record: SetAsideGroup | 'none' | null, claim: SetAsideGroup): boolean {
  if (record === null || record === 'none') return false;
  if (record === claim) return true;
  if (claim === 'VOSB' && record === 'SDVOSB') return true;
  if (claim === 'WOSB' && record === 'EDWOSB') return true;
  return false;
}

function sentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
}

const SET_ASIDE_CLAIM = /\bset[- ]?asides? (?:for|to)\b|\bset aside for\b|\breserved for\b/i;
const SHARE_CLAIM = /\bcounts? toward (?:your|their|the prime'?s?) [^.]{0,40}\b(?:share|goal)\b|\bhelps? (?:your|their) [^.]{0,30}\b(?:share|goal)\b/i;
const NEGATED = /\bnot (?:set aside|reserved)|\bnever set aside|\bwas not\b|\bwere not\b|\bisn'?t\b|\baren'?t\b|\bno set[- ]?aside\b/i;
const CURRENT_HOLDER = /\b(?:currently holds?|current (?:holder|incumbent|contract holder)|is the incumbent|holds the (?:current )?contract|now holds|is performing)\b/i;

/** Check one answer against this turn's evidence. Never throws. */
export function checkClaims(text: string, evidence: string[], today: string): ClaimIssue[] {
  const issues: ClaimIssue[] = [];
  if (!text) return issues;
  const facts = contractFactsFrom(evidence);
  const ev = evidence.join('\n');
  const sents = sentences(text);
  // Ids the answer cites anywhere, for claims phrased about "the jobs I'm pointing you to".
  const citedIds = idsIn(text).filter((id) => facts.has(id));

  for (const s of sents) {
    const isAside = SET_ASIDE_CLAIM.test(s);
    const isShare = SHARE_CLAIM.test(s);
    if ((isAside || isShare) && !NEGATED.test(s)) {
      const group = groupInClaim(s);
      if (group) {
        const inSentence = idsIn(s).filter((id) => facts.has(id));
        const ids = inSentence.length ? inSentence : citedIds;
        for (const id of ids) {
          const f = facts.get(id)!;
          if (!f.setAsides.length) continue; // not reported: nothing to contradict (the rules cover wording)
          const groups = f.setAsides.map(groupOfRecord);
          if (groups.some((g) => satisfies(g, group))) continue;
          const shown = f.setAsides[0];
          issues.push({
            kind: isShare ? 'share_claim_mismatch' : 'set_aside_mismatch', id,
            correction: `${id} was not set aside for ${group}: its record shows "${shown}".`,
            sentence: s.slice(0, 240),
          });
        }
      }
    }
    if (CURRENT_HOLDER.test(s)) {
      for (const id of idsIn(s)) {
        const f = facts.get(id);
        if (f?.end && f.end < today) issues.push({ kind: 'ended_contract_as_current', id, correction: `${id} ended ${f.end}; its holder is not the current holder.`, sentence: s.slice(0, 240) });
      }
    }
  }

  // "SBA-certified" with no SBA certification in any tool result.
  if (/\bSBA[- ]certified\b/i.test(text) && !/sam_sba_certification_list|SBA[- ]certified|SBA certification/i.test(ev)) {
    issues.push({ kind: 'sba_certified_unsupported', sentence: (sents.find((x) => /\bSBA[- ]certified\b/i.test(x)) ?? '').slice(0, 240), correction: 'No tool result shows an SBA certification; say "self-certified in SAM" or "per SAM registration" instead of "SBA-certified".' });
  }

  // A blanket coverage claim next to a row (in the answer) that says the count is missing.
  const blanket = /\b(?:every (?:one|contract|row|award)|all (?:of them|\d+|the contracts|of these))\b[^.]{0,40}\b(?:reported|had|has|show(?:s|ed)?)\b[^.]{0,20}\b(?:bid|offer)s?\b(?: counts?)?/i;
  const missing = /\b(?:bid|offer)s?(?: counts?)? (?:is |was |are |were )?(?:not (?:established|reported|available)|unknown)\b|\bnot reported\b/i;
  if (blanket.test(text) && missing.test(text)) {
    issues.push({ kind: 'coverage_contradiction', sentence: (sents.find((x) => blanket.test(x)) ?? '').slice(0, 240), correction: 'The answer says every contract reported a bid count, but at least one row says its count is not reported. State the real coverage ("offers reported on X of Y").' });
  }

  // One issue per id and kind.
  const seen = new Set<string>();
  return issues.filter((i) => { const k = `${i.kind}:${i.id ?? ''}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

/** The rewrite instruction for a revise step (tools off). */
export function claimRewriteNote(issues: ClaimIssue[]): string {
  return `These claims in your answer contradict this turn's records: ${issues.map((i) => i.correction).join(' ')} Rewrite the answer so every claim matches the records (pitch on capability and past work where a set-aside claim was wrong). Keep every citation marker [n] as written. Do not call tools.`;
}

/** The correction block when a claim survives the rewrite: honest, deterministic, shown first. */
export function claimCorrectionLead(issues: ClaimIssue[]): string {
  return ['Correction to the answer below, from the records:', ...issues.map((i) => `- ${i.correction}`), ''].join('\n');
}
