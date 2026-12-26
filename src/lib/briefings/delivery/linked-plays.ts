/**
 * Weekly teaming plays that record the opportunity they are about.
 *
 * The template's shared plays come from ONE model call that is given up to 10 opportunities, so nothing knows which
 * opportunity a play is about. Here each play is written from exactly one opportunity record, and this code stamps
 * that record's id and holder on it. What the model says about either is ignored, so the link is never a guess.
 */
import { filterByProfileAgencies } from '@/lib/alerts/agency-match';
import { isMaskedRecipient } from '@/lib/usaspending/record-checks';
import { extractAndParseJSON, generateBriefingJson } from './llm-router';
import { groundBriefingDates } from './date-grounding';
import type { WeeklyTeamingPlay } from './weekly-briefing-generator';

export type LinkedTeamingPlay = WeeklyTeamingPlay & { sourceId: string };

export interface PlayOpportunity {
  sourceId: string; title: string; agency: string; subAgency?: string; incumbent: string; value: number;
  status: string; naicsCode?: string;
}

/** One slow answer costs its own play, never the template. */
export const LINKED_PLAY_TIMEOUT_MS = 25_000;

const SYSTEM = 'You are a senior GovCon capture strategist.';

/**
 * True when at least one CONFIRMED agency list accepts the opportunity, by the same rule the weekly send uses.
 * Plays are written only for these: nobody else is ever shown one.
 */
export function wantedByConfirmedList(confirmedLists: string[][]): (opp: { agency: string; subAgency?: string }) => boolean {
  return (opp) => confirmedLists.some((agencies) => {
    const r = filterByProfileAgencies([opp], agencies, (o) => ({ department: o.agency, subTier: o.subAgency }), {
      agenciesSource: 'user_confirmed', matchSubAgencyToParentWhenSubTierMissing: true,
    });
    return r.applied && r.rows.length > 0;
  });
}

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const list = (v: unknown) => (Array.isArray(v) ? v.map(text).filter(Boolean) : []);

async function playFor(opp: PlayOpportunity, systemDates: string[]): Promise<LinkedTeamingPlay | null> {
  const prompt = `Write ONE teaming play for a small federal contractor that wants to team with the current holder of the contract below. Use ONLY this record. Do not name any other agency, contract or company. Do not invent facts, dates or people.

RECORD (REAL USASPENDING RECORD):
${JSON.stringify({ title: opp.title, agency: opp.agency, subAgency: opp.subAgency, holder: opp.incumbent, value: opp.value, status: opp.status, naicsCode: opp.naicsCode }, null, 2)}

Return ONLY valid JSON: { "strategyName", "whyTarget" (array), "whoToContact" (array of roles, not names), "suggestedOpener", "followUpMessage" }`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timed out')), LINKED_PLAY_TIMEOUT_MS);
  });
  try {
    const { text: answer } = await Promise.race([generateBriefingJson('weekly', SYSTEM, prompt, 1500), timeout]);
    const { briefing: p } = groundBriefingDates(extractAndParseJSON<Record<string, unknown>>(answer), prompt, systemDates);
    if (!text(p.strategyName) || !text(p.suggestedOpener)) return null;
    return {
      sourceId: opp.sourceId,
      playNumber: 1,
      strategyName: text(p.strategyName),
      targetCompany: opp.incumbent,
      whyTarget: list(p.whyTarget),
      whoToContact: list(p.whoToContact),
      suggestedOpener: text(p.suggestedOpener),
      followUpMessage: text(p.followUpMessage),
    };
  } catch (err) {
    console.warn(`[LinkedPlays] no play for ${opp.sourceId}:`, err instanceof Error ? err.message : err);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** One play per wanted opportunity that has a named holder. A failed one is left out. */
export async function generateLinkedPlays(
  opportunities: PlayOpportunity[],
  wants: (opp: PlayOpportunity) => boolean,
  systemDates: string[] = [],
): Promise<LinkedTeamingPlay[]> {
  const targets = opportunities.filter((o) => o.sourceId && text(o.incumbent) && !isMaskedRecipient(o.incumbent) && wants(o));
  const plays = await Promise.all(targets.map((o) => playFor(o, systemDates)));
  return plays.filter((p): p is LinkedTeamingPlay => p !== null);
}
