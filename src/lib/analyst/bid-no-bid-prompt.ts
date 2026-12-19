/**
 * Analyst bid/no-bid: the prompt, the system message, the call settings, the output shape and its parser. Moved out
 * of src/app/api/analyst/bid-no-bid/route.ts unchanged, so scripts/eval-bid-models.mts runs the exact production
 * request (Next.js route files may only export route handlers). src/lib/evals/bid-models-prompts.unit.test.ts pins the bytes.
 */
import { safeParseJSON } from '@/lib/utils/safe-parse-json';

export const BID_NO_BID_SYSTEM = 'You are a federal contracting BD analyst. You return only valid JSON in the exact shape requested — no markdown, no prose, no code fences.';
/** The callLLM settings the route sends (job 'reasoning', json). maxTokens is the ceiling #3331's guard checks. */
export const BID_NO_BID_CALL = { maxTokens: 1200, temperature: 0.2 } as const;

export interface AnalystOutput {
  recommendation: 'pursue' | 'watch' | 'skip';
  score: number;
  why_pursue: string[];
  concerns: string[];
  competitors_likely: string[];
  effort_estimate: string;
  next_step: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function buildBidNoBidPrompt(opp: any, profile: any, realCompetitors: string[] = [], predecessorBlock = ''): string {
  const naicsList = (profile?.naics_codes || []).slice(0, 8).join(', ') || 'not set';
  const setAsides = (profile?.set_aside_preferences || []).join(', ') || 'not set';
  const agencies = (profile?.target_agencies || profile?.agencies || []).slice(0, 5).join(', ') || 'not set';
  const businessType = profile?.business_type || 'not set';

  const description = typeof opp.description === 'string' && opp.description.length > 0
    ? opp.description.slice(0, 6000)
    : '(no description text on file)';

  // Tight, structured prompt. We want JSON back; the system message
  // enforces no-prose, and the user message gives every signal the
  // Analyst should weigh per the PRD §150 "Bid/No-Bid Analysis" spec.
  return `You are the "Analyst" agent in a federal contracting BD team. Your job: tell this small business contractor whether to bid on this opportunity.

USER'S COMPANY PROFILE:
- Business type / certifications: ${businessType}
- Set-aside preferences: ${setAsides}
- NAICS codes pursued: ${naicsList}
- Target agencies: ${agencies}

OPPORTUNITY:
- Title: ${opp.title || '(untitled)'}
- Notice type: ${opp.notice_type || '(unknown)'}
- Agency: ${opp.department || '(unknown)'}${opp.sub_tier ? ` › ${opp.sub_tier}` : ''}${opp.office ? ` › ${opp.office}` : ''}
- NAICS: ${opp.naics_code || '(none)'}
- PSC: ${opp.psc_code || '(none)'}
- Set-aside: ${opp.set_aside_description || opp.set_aside || 'unrestricted'}
- Posted: ${opp.posted_date || '(unknown)'}
- Response deadline: ${opp.response_deadline || '(unknown)'}
- Place of performance: ${[opp.pop_city, opp.pop_state, opp.pop_country].filter(Boolean).join(', ') || '(unknown)'}
- Solicitation #: ${opp.solicitation_number || '(none)'}
- Attachments available: ${Array.isArray(opp.attachments) && opp.attachments.length > 0 ? `yes (${opp.attachments.length})` : 'no'}
${realCompetitors.length > 0 ? `\nTOP PRIMES IN THIS NAICS (real USASpending FY data — use ONLY these for competitors_likely):\n${realCompetitors.map(c => `- ${c}`).join('\n')}` : ''}
${predecessorBlock ? `\nLIKELY INCUMBENT CONTRACT (real USASpending data — this is the work being recompeted; use it for competitors_likely, effort_estimate, and next_step):\n${predecessorBlock}` : ''}

DESCRIPTION (truncated to 6K chars):
${description}

Return ONLY valid JSON matching exactly this shape — no markdown, no commentary, no code fences:

{
  "recommendation": "pursue" | "watch" | "skip",
  "score": <integer 0-100>,
  "why_pursue": [<short reasons this is a good fit, max 5, each under 100 chars>],
  "concerns": [<risks or unknowns the user should verify, max 4, each under 100 chars>],
  "competitors_likely": [<max 3 — use ONLY names from the "TOP PRIMES IN THIS NAICS" list above (real award data). If that list is empty, return ["(research the predecessor contract on USASpending)"]. NEVER invent company names.>],
  "effort_estimate": "<one short sentence covering proposal effort + team needs>",
  "next_step": "<one short imperative sentence the user should do next>"
}

RULES:
- "pursue" = strong fit (score 70+), user should commit resources
- "watch" = monitor (score 40-69), needs verification or partner
- "skip" = poor fit (score 0-39), wrong cert / wrong size / wrong domain
- If the opp's set-aside excludes the user's business type, recommend "skip" with the mismatch as the first concern
- If NAICS doesn't match user's NAICS codes, drop score by at least 30
- If deadline is within 7 days, mention urgency in concerns
- Be concrete. Avoid filler like "consider the opportunity carefully"`;
}

export function parseAnalystJson(text: string): AnalystOutput | null {
  // Use the shared safeParseJSON helper which handles code fences,
  // wrapper prose, control chars, newlines-in-strings, and 2-pass
  // sanitization. Returns null fallback if all attempts fail.
  const parsed = safeParseJSON<unknown>(text, {
    fallback: null,
    source: 'analyst.bidNoBid',
  });
  if (parsed && validateShape(parsed)) return parsed;
  return null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function validateShape(obj: any): obj is AnalystOutput {
  if (!obj || typeof obj !== 'object') return false;
  if (!['pursue', 'watch', 'skip'].includes(obj.recommendation)) return false;
  if (typeof obj.score !== 'number') return false;
  if (!Array.isArray(obj.why_pursue)) return false;
  if (!Array.isArray(obj.concerns)) return false;
  if (!Array.isArray(obj.competitors_likely)) return false;
  if (typeof obj.effort_estimate !== 'string') return false;
  if (typeof obj.next_step !== 'string') return false;
  return true;
}
