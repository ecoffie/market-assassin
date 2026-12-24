/**
 * Upcoming forecasts and open notices from the agency and NAICS pairs a contractor sells most to.
 * Supabase only. Rows come from the same agency AND the same NAICS code; nothing is widened to fill space.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { MIN_BODY, opportunitySlug, opportunityStatus } from './opportunities';
import { AGENCIES_SEO } from '@/data/agencies-seo';
import { forecastSourceCodesForAgencySlug, toForecastLinks, type ForecastRow } from './forecast-pages';

export interface AgencyNaicsPair { agency: string; naics: string }

export interface UpcomingForecast {
  href: string; title: string; agency: string; naics: string;
  period: string | null; value: string | null;
  /** When Mindy last read this row from the agency's forecast. */
  syncedOn: string | null;
}
export interface UpcomingNotice {
  href: string; title: string; agency: string; naics: string; type: string | null; deadline: string;
}
export interface UpcomingWork { forecasts: UpcomingForecast[]; notices: UpcomingNotice[] }

/** A listed page can be served for up to 7 days, so a notice must stay open at least that long. */
export const NOTICE_MIN_DAYS_OPEN = 7;
const PER_PAIR = 3;
const MAX_ROWS = 6;

/** USAspending agency name → the department text SAM.gov notices carry. */
export function samDepartment(agency: string): string {
  const a = agency.trim();
  if (/^department of defense$/i.test(a)) return 'DEPT OF DEFENSE';
  const m = /^department of (the )?(.+)$/i.exec(a);
  return m ? `${m[2].toUpperCase()}, DEPARTMENT OF${m[1] ? ' THE' : ''}` : a.toUpperCase();
}

const agencySlugOf = (name: string) => AGENCIES_SEO.find((a) => a.name.toLowerCase() === name.trim().toLowerCase())?.slug ?? null;

/** Still ahead: an award date from today on, or no award date and a fiscal year that has not ended. */
export function isUpcoming(r: Pick<ForecastRow, 'anticipated_award_date' | 'fiscal_year'>, today: string): boolean {
  if (r.anticipated_award_date) return r.anticipated_award_date.slice(0, 10) >= today;
  const fy = Number(/(\d{4})/.exec(r.fiscal_year ?? '')?.[1]);
  return Number.isFinite(fy) && `${fy}-09-30` >= today;
}

type NoticeRow = { notice_id: string; title: string; description: string | null; notice_type: string | null; response_deadline: string | null; active: boolean | null };

function client(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return url && key ? createClient(url, key, { auth: { persistSession: false } }) : null;
}

async function forecastsFor(db: SupabaseClient, p: AgencyNaicsPair, now: Date): Promise<UpcomingForecast[]> {
  const slug = agencySlugOf(p.agency);
  const codes = slug ? forecastSourceCodesForAgencySlug(slug) : [];
  if (codes.length === 0) return [];
  const today = now.toISOString().slice(0, 10);
  const { data, error } = await db
    .from('agency_forecasts')
    .select('id, source_agency, title, naics_code, estimated_value_min, estimated_value_max, estimated_value_range, anticipated_award_date, solicitation_date, fiscal_year, anticipated_quarter, status, last_synced_at')
    .in('source_agency', codes)
    .eq('naics_code', p.naics)
    .not('title', 'is', null)
    .or(`anticipated_award_date.gte.${today},anticipated_award_date.is.null`)
    .order('anticipated_award_date', { ascending: true, nullsFirst: false })
    .order('id', { ascending: true })
    .limit(PER_PAIR * 20);
  if (error) throw new Error(`forecasts ${p.agency}/${p.naics}: ${error.message}`);
  const rows = ((data ?? []) as unknown as Array<ForecastRow & { last_synced_at: string | null }>).filter((r) => isUpcoming(r, today));
  const synced = new Map(rows.map((r) => [String(r.id), r.last_synced_at?.slice(0, 10) ?? null]));
  return toForecastLinks(rows, PER_PAIR, now).map((f) => ({
    href: `/forecasts/${f.slug}`, title: f.title, agency: p.agency, naics: p.naics, period: f.period, value: f.value,
    syncedOn: synced.get(f.slug.slice(-36)) ?? null,
  }));
}

async function noticesFor(db: SupabaseClient, p: AgencyNaicsPair, now: Date): Promise<UpcomingNotice[]> {
  const { data, error } = await db
    .from('sam_opportunities')
    .select('notice_id, title, description, notice_type, response_deadline, active')
    .eq('active', true)
    .eq('naics_code', p.naics)
    .eq('department', samDepartment(p.agency))
    .gte('response_deadline', new Date(now.getTime() + NOTICE_MIN_DAYS_OPEN * 86_400_000).toISOString())
    .or('notice_type.is.null,notice_type.not.ilike.*award*')
    .order('response_deadline', { ascending: true })
    .limit(PER_PAIR * 6);
  if (error) throw new Error(`notices ${p.agency}/${p.naics}: ${error.message}`);
  return ((data ?? []) as NoticeRow[])
    // The notice page needs a real title and body; never link one that would not serve.
    .filter((r) => (r.title ?? '').trim().length >= 8 && (r.description ?? '').trim().length >= MIN_BODY)
    .filter((r) => opportunityStatus(r, now) === 'open')
    .slice(0, PER_PAIR)
    .map((r) => ({
      href: `/opportunity/${opportunitySlug(r.title, r.notice_id)}`, title: r.title.trim(), agency: p.agency, naics: p.naics,
      type: r.notice_type, deadline: String(r.response_deadline).slice(0, 10),
    }));
}

/** null = the read failed (the caller shows the stored copy); an empty result is a real answer. */
export async function getUpcomingWork(pairs: readonly AgencyNaicsPair[], now: Date = new Date()): Promise<UpcomingWork | null> {
  const db = client();
  if (!db) return null;
  try {
    const [f, n] = await Promise.all([
      Promise.all(pairs.map((p) => forecastsFor(db, p, now))),
      Promise.all(pairs.map((p) => noticesFor(db, p, now))),
    ]);
    const once = <T extends { href: string }>(rows: T[]) => [...new Map(rows.map((r) => [r.href, r])).values()];
    return {
      forecasts: once(f.flat()).slice(0, MAX_ROWS),
      notices: once(n.flat()).sort((a, b) => a.deadline.localeCompare(b.deadline)).slice(0, MAX_ROWS),
    };
  } catch (e) {
    console.error('[seo/contractor-upcoming] read failed:', (e as Error).message);
    return null;
  }
}

/** The stored copy with anything that has since closed removed. */
export function stillOpen(u: UpcomingWork, today: string): UpcomingWork {
  return { forecasts: u.forecasts, notices: u.notices.filter((n) => n.deadline >= today) };
}
