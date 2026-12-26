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
import { isInternalTestAccount } from '@/lib/mindy/campaign-exclusions';
import { extractAndParseJSON, generateBriefingJson } from './llm-router';
import { dateKeys, groundBriefingDates } from './date-grounding';
import { usableHolders } from './incumbent-grounding';
import { fetchBriefingAudienceCandidates, type BriefingAudienceUser } from './rollout';
import type { PrecomputedWeeklyBriefing, WeeklyTeamingPlay } from './weekly-briefing-generator';

export type LinkedTeamingPlay = WeeklyTeamingPlay & { sourceId: string };
/** `linkedPlays` on a stored template. `rev` goes up with every save, so two runs can never overwrite each other. */
export interface LinkedPlays { rev: number; plays: LinkedTeamingPlay[] }
export type PlayOpportunity = Pick<PrecomputedWeeklyBriefing['opportunities'][number],
  'sourceId' | 'title' | 'agency' | 'subAgency' | 'incumbent' | 'value' | 'status' | 'naicsCode'>;
export type AudienceMember = Pick<BriefingAudienceUser, 'naics_codes' | 'agencies' | 'agencies_source'>

/** One slow answer costs its own play. The request itself is cancelled, and no fallback model is tried. */
export const LINKED_PLAY_TIMEOUT_MS = 25_000;
/** Kept free to save a template's plays once they are written. */
const SAVE_MS = 5_000;
/** With less than this left, a template waits for the next run of the job. */
export const MIN_BUDGET_MS = SAVE_MS + 5_000;
const READ_MS = 10_000;

const SYSTEM = 'You are a senior GovCon capture strategist.';
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const list = (v: unknown) => (Array.isArray(v) ? v.map(text).filter(Boolean) : []);
const sector = (code: string) => String(code ?? '').replace(/\D/g, '').slice(0, 3);

/**
 * The opportunities worth a play in a template with these NAICS codes: those the CONFIRMED list of a customer who can
 * be matched to that template accepts (the send falls back to a shared 3-digit NAICS prefix), by the send's own rule.
 */
export function wantedByConfirmed(customers: AudienceMember[], templateNaics: string[]): (opp: Pick<PlayOpportunity, 'agency' | 'subAgency'>) => boolean {
  const sectors = new Set(templateNaics.map(sector).filter(Boolean));
  const lists = customers
    .filter((c) => (c.naics_codes || []).some((n) => sectors.has(sector(n))))
    .map((c) => compileProfileAgencies(c.agencies, { agenciesSource: c.agencies_source, matchSubAgencyToParentWhenSubTierMissing: true }))
    .filter((c) => c.applied);
  return (opp) => lists.some((c) => c.matches(opp.agency, opp.subAgency));
}

async function playFor(opp: PlayOpportunity, timeoutMs: number, systemDates: string[]): Promise<LinkedTeamingPlay | null> {
  const prompt = `Write ONE teaming play for a small federal contractor that wants to team with the current holder of the contract below. Use ONLY this record. Do not name any other agency, contract or company. Do not invent facts, dates or people.

RECORD (REAL USASPENDING RECORD):
${JSON.stringify({ title: opp.title, agency: opp.agency, subAgency: opp.subAgency, holder: opp.incumbent, value: opp.value, status: opp.status, naicsCode: opp.naicsCode }, null, 2)}

Return ONLY valid JSON: { "strategyName", "whyTarget" (array), "whoToContact" (array of roles, not names), "suggestedOpener", "followUpMessage" }`;
  try {
    const { text: answer } = await within(timeoutMs, 'model', (signal) => generateBriefingJson('weekly', SYSTEM, prompt, 1500, signal));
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
 * fetch for the database client this step uses. At the deadline every request in flight is cancelled and no new one is
 * sent, however deep in the audience lookup it starts. A save the database had already accepted can still land late;
 * that is safe, because it only lands on the exact template and revision it was written from.
 */
export function fetchUntil(deadlineMs: number, send: typeof fetch = fetch): typeof fetch {
  return (input, init) => {
    const left = deadlineMs - Date.now();
    if (left <= 0) return Promise.reject(new Error('linked plays: past the deadline, request not sent'));
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), left);
    const signal = init?.signal ? AbortSignal.any([init.signal, abort.signal]) : abort.signal;
    return send(input, { ...init, signal }).finally(() => clearTimeout(timer));
  };
}

/** `work`, cancelled and abandoned after `ms`. The caller never waits longer, even if the work ignores the signal. */
async function within<T>(ms: number, label: string, work: (signal: AbortSignal) => PromiseLike<T>): Promise<T> {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { abort.abort(); reject(new Error(`${label}: timed out`)); }, Math.max(0, ms));
  });
  try { return await Promise.race([work(abort.signal), timeout]); } finally { clearTimeout(timer); }
}

/**
 * Add `linkedPlays` to this week's stored templates, and fill in any play an earlier run could not write. Never throws, and never runs past `deadlineMs`:
 * every read, model call and save is bounded by it. Whatever is left is picked up by the job's next run. `waiting` is
 * null when it stopped early, so how many are left is unknown. `db` should use fetchUntil(deadlineMs).
 *
 * The customers are the send's own audience, so a play is written for exactly the people who could be sent it.
 * A save only lands on the template it was written from, and only if no other run has saved plays since: first one wins.
 */
export async function addLinkedPlays(db: SupabaseClient, weekOf: string, deadlineMs: number): Promise<{ updated: number; waiting: number | null }> {
  let updated = 0;
  let waiting: number | null = null;
  const left = () => deadlineMs - Date.now();
  try {
    if (left() < MIN_BUDGET_MS) return { updated, waiting };
    const audience = await within(Math.min(READ_MS, left()), 'audience', () => fetchBriefingAudienceCandidates(db));
    const customers = audience.filter((u) => u.agencies_source === 'user_confirmed' && !isInternalTestAccount(u.email));
    if (customers.length === 0) return { updated, waiting: 0 };

    const { data: templates, error: templatesError } = await within(Math.min(READ_MS, left()), 'templates', (signal) => db.from('briefing_templates')
      .select('naics_profile, naics_profile_hash, generated_at, briefing_content') // truncation-ok: one week, one row per NAICS profile
      .eq('template_date', weekOf).eq('briefing_type', 'weekly').abortSignal(signal));
    if (templatesError) throw new Error(`templates: ${templatesError.message}`);

    waiting = 0;
    for (const t of templates ?? []) {
      const content = t.briefing_content as (PrecomputedWeeklyBriefing & { linkedPlays?: LinkedPlays; templateId?: string }) | null;
      if (!content) continue;
      const have = content.linkedPlays;
      const written = new Set(have?.plays.map((p) => p.sourceId));
      const targets = playTargets(content.opportunities, wantedByConfirmed(customers, String(t.naics_profile).match(/\d+/g) ?? [])).filter((o) => !written.has(o.sourceId));
      if (targets.length === 0) continue;
      if (left() < MIN_BUDGET_MS) { waiting++; continue; }
      const added = await generateLinkedPlays(targets, {
        timeoutMs: Math.min(LINKED_PLAY_TIMEOUT_MS, left() - SAVE_MS), systemDates: [...dateKeys(weekOf), ...dateKeys(new Date().toISOString())],
      });
      if (added.length < targets.length) waiting++;
      if (added.length === 0) continue;
      const linkedPlays: LinkedPlays = { rev: (have?.rev ?? 0) + 1, plays: [...(have?.plays ?? []), ...added] };
      const is = (v: string | number | undefined): [string, string] => (v === undefined ? ['is', 'null'] : ['eq', String(v)]);
      const { count, error } = await within(left(), 'save', (signal) => db.from('briefing_templates')
        .update({ briefing_content: { ...content, linkedPlays } }, { count: 'exact' })
        .eq('naics_profile_hash', t.naics_profile_hash).eq('template_date', weekOf).eq('briefing_type', 'weekly')
        // The very template this was written from, and no plays saved by another run since.
        .eq('generated_at', t.generated_at)
        .filter('briefing_content->>templateId', ...is(content.templateId))
        .filter('briefing_content->linkedPlays->>rev', ...is(have?.rev))
        .abortSignal(signal));
      if (error) throw new Error(`save: ${error.message}`);
      if (count) updated++;
      else console.log(`[LinkedPlays] ${t.naics_profile_hash.slice(0, 8)}: another run changed this template first, left as it is`);
    }
  } catch (err) {
    waiting = null;
    console.error('[LinkedPlays] stopped, confirmed customers may get no teaming plays:', err instanceof Error ? err.message : err);
  }
  return { updated, waiting };
}
