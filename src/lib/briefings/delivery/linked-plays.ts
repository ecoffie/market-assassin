/**
 * Weekly teaming plays that record the opportunity they are about.
 *
 * The template's shared plays come from ONE model call that is given up to 10 opportunities, so nothing knows which
 * opportunity a play is about. Here each play is written from exactly one opportunity record, and this code stamps
 * that record's id and holder on it. What the model says about either is ignored, so the link is never a guess.
 *
 * It runs only AFTER a template is stored: optional work can never delay or lose a template.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { compileProfileAgencies } from '@/lib/alerts/agency-match';
import { extractAndParseJSON, generateBriefingJson } from './llm-router';
import { dateKeys, groundBriefingDates } from './date-grounding';
import { usableHolders } from './incumbent-grounding';
import type { PrecomputedWeeklyBriefing, WeeklyTeamingPlay } from './weekly-briefing-generator';

export type LinkedTeamingPlay = WeeklyTeamingPlay & { sourceId: string };
export type PlayOpportunity = Pick<PrecomputedWeeklyBriefing['opportunities'][number],
  'sourceId' | 'title' | 'agency' | 'subAgency' | 'incumbent' | 'value' | 'status' | 'naicsCode'>;
export interface ConfirmedCustomer { naics_codes: string[] | null; agencies: string[] | null }

/** One slow answer costs its own play. The request itself is cancelled, and no fallback model is tried. */
export const LINKED_PLAY_TIMEOUT_MS = 25_000;
/** With less than this left, a template waits for the next run of the job. */
export const MIN_BUDGET_MS = 5_000;

const SYSTEM = 'You are a senior GovCon capture strategist.';
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const list = (v: unknown) => (Array.isArray(v) ? v.map(text).filter(Boolean) : []);
const sector = (code: string) => String(code ?? '').replace(/\D/g, '').slice(0, 3);

/**
 * The opportunities worth a play in a template with these NAICS codes: those the CONFIRMED list of a customer who can
 * be matched to that template accepts (the send falls back to a shared 3-digit NAICS prefix), by the send's own rule.
 */
export function wantedByConfirmed(customers: ConfirmedCustomer[], templateNaics: string[]): (opp: Pick<PlayOpportunity, 'agency' | 'subAgency'>) => boolean {
  const sectors = new Set(templateNaics.map(sector).filter(Boolean));
  const lists = customers
    .filter((c) => (c.naics_codes || []).some((n) => sectors.has(sector(n))))
    .map((c) => compileProfileAgencies(c.agencies, { agenciesSource: 'user_confirmed', matchSubAgencyToParentWhenSubTierMissing: true }))
    .filter((c) => c.applied);
  return (opp) => lists.some((c) => c.matches(opp.agency, opp.subAgency));
}

async function playFor(opp: PlayOpportunity, timeoutMs: number, systemDates: string[]): Promise<LinkedTeamingPlay | null> {
  const prompt = `Write ONE teaming play for a small federal contractor that wants to team with the current holder of the contract below. Use ONLY this record. Do not name any other agency, contract or company. Do not invent facts, dates or people.

RECORD (REAL USASPENDING RECORD):
${JSON.stringify({ title: opp.title, agency: opp.agency, subAgency: opp.subAgency, holder: opp.incumbent, value: opp.value, status: opp.status, naicsCode: opp.naicsCode }, null, 2)}

Return ONLY valid JSON: { "strategyName", "whyTarget" (array), "whoToContact" (array of roles, not names), "suggestedOpener", "followUpMessage" }`;
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { abort.abort(); reject(new Error('timed out')); }, timeoutMs);
  });
  try {
    const { text: answer } = await Promise.race([generateBriefingJson('weekly', SYSTEM, prompt, 1500, abort.signal), timeout]);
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

/** The opportunities that get a play: a real id (once each), a named holder, and wanted by someone. */
export function playTargets(opportunities: unknown, wants: (opp: PlayOpportunity) => boolean): PlayOpportunity[] {
  const seen = new Set<string>();
  const out: PlayOpportunity[] = [];
  for (const raw of Array.isArray(opportunities) ? (opportunities as Array<PlayOpportunity | null>) : []) {
    const sourceId = text(raw?.sourceId);
    if (!raw || !sourceId || seen.has(sourceId) || !usableHolders([raw.incumbent]).length || !wants(raw)) continue;
    seen.add(sourceId);
    out.push({ ...raw, sourceId, incumbent: text(raw.incumbent) });
  }
  return out;
}

/** One play per target. A failed one is left out. */
export async function generateLinkedPlays(targets: PlayOpportunity[], { timeoutMs = LINKED_PLAY_TIMEOUT_MS, systemDates = [] as string[] } = {}): Promise<LinkedTeamingPlay[]> {
  const plays = await Promise.all(targets.map((o) => playFor(o, timeoutMs, systemDates)));
  return plays.filter((p): p is LinkedTeamingPlay => p !== null);
}

/**
 * Add `linkedPlays` to this week's stored templates that lack them. Never throws and stops by `deadlineMs`: whatever is
 * left is picked up by the job's next run. A template is only updated if it has not been rewritten since it was read.
 */
export async function addLinkedPlays(db: SupabaseClient, weekOf: string, deadlineMs: number): Promise<{ updated: number; waiting: number }> {
  let updated = 0;
  let waiting = 0;
  try {
    const { data: customers, error: customersError } = await db.from('user_notification_settings')
      .select('naics_codes, agencies') // truncation-ok: a subset of the ~200 briefings_enabled customers
      .eq('is_active', true).eq('briefings_enabled', true).eq('agencies_source', 'user_confirmed')
      .abortSignal(AbortSignal.timeout(10_000));
    if (customersError) throw new Error(`confirmed customers: ${customersError.message}`);
    if (!customers?.length) return { updated, waiting };

    const { data: templates, error: templatesError } = await db.from('briefing_templates')
      .select('naics_profile, naics_profile_hash, generated_at, briefing_content') // truncation-ok: one week, one row per NAICS profile
      .eq('template_date', weekOf).eq('briefing_type', 'weekly')
      .abortSignal(AbortSignal.timeout(10_000));
    if (templatesError) throw new Error(`templates: ${templatesError.message}`);

    for (const t of templates ?? []) {
      const content = t.briefing_content as (PrecomputedWeeklyBriefing & { linkedPlays?: LinkedTeamingPlay[] }) | null;
      if (!content || content.linkedPlays) continue;
      const targets = playTargets(content.opportunities, wantedByConfirmed(customers as ConfirmedCustomer[], String(t.naics_profile).match(/\d+/g) ?? []));
      if (targets.length === 0) continue;
      const left = deadlineMs - Date.now();
      if (left < MIN_BUDGET_MS) { waiting++; continue; }
      const linkedPlays = await generateLinkedPlays(targets, {
        timeoutMs: Math.min(LINKED_PLAY_TIMEOUT_MS, left), systemDates: [...dateKeys(weekOf), ...dateKeys(new Date().toISOString())],
      });
      if (linkedPlays.length === 0) { waiting++; continue; }
      const { error } = await db.from('briefing_templates').update({ briefing_content: { ...content, linkedPlays } })
        .eq('naics_profile_hash', t.naics_profile_hash).eq('template_date', weekOf).eq('briefing_type', 'weekly').eq('generated_at', t.generated_at);
      if (error) throw new Error(`save: ${error.message}`);
      updated++;
    }
  } catch (err) {
    console.error('[LinkedPlays] stopped, confirmed customers may get no teaming plays:', err instanceof Error ? err.message : err);
  }
  return { updated, waiting };
}
