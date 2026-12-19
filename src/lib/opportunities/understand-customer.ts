/**
 * understand_customer — first Customer Journey transition after specific FIND.
 *
 * Seam A (find_opportunities) is complete. This is UNDERSTAND only:
 *   1. What we can verify from this opportunity/buyer (SAM notice)
 *   2. What broader Mindy research indicates (curated — NOT "what they actually care about")
 *   3. What that suggests you emphasize (derived suggestion — NOT buyer fact)
 *
 * Sequencing: FIND → UNDERSTAND → PATHWAY/TALENT (next PR) → POSITION/ACT.
 * Do NOT end with set-aside-first qualification. End with the capability/door ask.
 *
 * No Capability statement / Response / Meeting brief yet.
 * Facts come from SAM cache + getUnifiedAgencyIntelligence — no LLM fabrication.
 */
import { createClient } from '@supabase/supabase-js';
import { getUnifiedAgencyIntelligence } from '@/lib/agency-intelligence';
import { LEGACY_GAO_MAX_AGE_YEARS } from '@/lib/agency-intelligence/legacy-gao-currency';
import { isCitedFinding } from '@/lib/agency-intelligence/cited-findings';
import { getAgency } from '@/lib/agency-hierarchy/unified-search';
import { normalizeAgencyKey } from '@/lib/gov-contacts/agency-key';
import { findNewerVersion, newerVersionNote, type NewerVersion } from '@/lib/sam/newer-version';

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY!;

/** A cited GAO / Inspector General finding (Ask Mindy Backend Spec, Nov 21 2026). */
export interface CitedFinding {
  claim: string;
  document_number: string | null;
  published_at: string | null;
  source_url: string;
}

type IntelCitation = { claim: string; provenance: string; source_url: string | null; document_number: string | null; published_at: string | null };

/**
 * The buyer pain points understand_customer may state: ONLY cited findings (SOURCE_FACT with a source
 * link), each with its report number and date. Legacy static-file claims, uncited interpretations and
 * legacy GovInfo titles are withheld and counted — "never invent buyer pain points". Same rule as
 * get_agency_intel.
 */
export function citedAgencyFindings(intel: {
  painPoints?: string[];
  painPointCitations?: IntelCitation[];
  gaoReports?: string[];
}): { pain_points: string[]; cited_findings: CitedFinding[]; withheld_unsourced: number } {
  const citations = intel.painPointCitations ?? [];
  const cited: CitedFinding[] = citations
    // The shared rule (src/lib/agency-intelligence/cited-findings.ts), same as get_agency_intel.
    .filter((c) => isCitedFinding({ provenance: c.provenance, source_url: c.source_url, text: c.claim }))
    .map((c) => ({ claim: c.claim, document_number: c.document_number, published_at: c.published_at, source_url: c.source_url as string }));
  const display = cited.map((c) => {
    if (c.document_number) return c.claim.includes(c.document_number) ? c.claim : `${c.claim} (Source: ${c.document_number})`;
    let host = 'source';
    try { host = new URL(c.source_url).host; } catch { /* keep the generic label */ }
    return `${c.claim} (Source: ${host})`;
  });
  // With citations, painPoints is their display list (same rows); without, every display string is unsourced.
  const uncitedPainPoints = citations.length ? citations.length - cited.length : (intel.painPoints ?? []).filter((s) => s.trim()).length;
  const withheld = uncitedPainPoints + (intel.gaoReports ?? []).length;
  return { pain_points: display, cited_findings: cited, withheld_unsourced: withheld };
}

export interface UnderstandCustomerInput {
  /** SAM notice UUID from find_opportunities open_now.items[].notice_id */
  notice_id?: string | null;
  /** Buying agency — used when notice lacks department, or as research key. */
  agency?: string | null;
}

export type ProvenanceKind =
  | 'sam_notice'
  | 'mindy_curated_intel'
  | 'derived_suggestion_not_buyer_fact'
  | 'unavailable';

export interface UnderstandSectionMeta {
  /** Host-facing heading — use this, not informal "actually cares about". */
  display_title: string;
  provenance: ProvenanceKind;
  /** One-line epistemic status for the host to say up front, before listing claims. */
  provenance_label: string;
}

export interface UnderstandNextAction {
  prompt: string;
  requires_confirmation: boolean;
  /** PATHWAY tool not built yet — host asks in plain English and waits. */
  tool?: string;
  credits?: number;
}

export interface UnderstandCustomerResult {
  customer: {
    notice_id: string | null;
    solicitation_number: string | null;
    title: string | null;
    agency: string | null;
    sub_agency: string | null;
    sam_url: string | null;
  };
  /** Host MUST present sections under these titles / provenance labels — not "actually cares about". */
  presentation: {
    sections: {
      opportunity: UnderstandSectionMeta;
      research: UnderstandSectionMeta;
      emphasize: UnderstandSectionMeta;
    };
    host_rules: string[];
  };
  the_opportunity_says: {
    status: 'grounded' | 'empty' | 'unavailable';
    notice_type: string | null;
    set_aside: string | null;
    naics_code: string | null;
    response_deadline: string | null;
    excerpts: string[];
    stated_focus: string[];
    note: string | null;
    /**
     * Set when this notice is an OLDER version of its solicitation (#3279 / #3283, rule 9): the family's current
     * amendment is a different, later notice. response_deadline above is THIS record's and must not be presented as
     * current. The same shared helper feeds lookup_solicitation and the app's pasted-link search.
     */
    newer_version?: NewerVersion;
    newer_version_note?: string;
  };
  broader_agency_research_shows: {
    status: 'grounded' | 'empty' | 'unavailable';
    agency_name: string | null;
    /** Cited GAO / Inspector General findings only (display text). Nothing unsourced. */
    pain_points: string[];
    /** The same findings, structured: report number, date and link for each. */
    cited_findings: CitedFinding[];
    /**
     * Claims NOT returned because they carry no GAO / IG citation (legacy file, uncited interpretations, legacy GovInfo
     * titles). null = UNKNOWN: a reader failed and no unsourced claims were observed as withheld (never reported as 0).
     */
    withheld_unsourced: number | null;
    /** True when withheld_unsourced is a lower bound ("at least N") because a reader failed and unread records may exist. */
    withheld_unsourced_lower_bound?: boolean;
    /** True when the legacy GovInfo (agency_intelligence) query failed, so unread legacy records could not be checked. */
    legacy_read_failed?: boolean;
    priorities: string[];
    gao_reports: string[];
    spending_patterns: string[];
    sources: string[];
    note: string | null;
  };
  what_that_suggests_you_emphasize: {
    status: 'grounded' | 'empty' | 'unavailable';
    bullets: string[];
    method: string;
    note: string | null;
  };
  _next: UnderstandNextAction[];
  _meta: {
    grounded: boolean;
    degraded: boolean;
    has_opportunity: boolean;
    has_agency_research: boolean;
    journey: 'understand';
    next_outputs_not_yet: ['capability_statement', 'response', 'meeting_brief'];
  };
}

/** Plain-English ask that ends UNDERSTAND — Current Intelligence next, not set-aside-first. */
export const UNDERSTAND_CAI_NEXT_PROMPT =
  'Want me to show you what’s changed about how this customer is buying this work?';

/** @deprecated Potato v1 routes UNDERSTAND → CURRENT INTELLIGENCE, not straight to PATHWAY. */
export const UNDERSTAND_PATHWAY_NEXT_PROMPT = UNDERSTAND_CAI_NEXT_PROMPT;

export function buildUnderstandNext(): UnderstandNextAction[] {
  return [
    {
      prompt: UNDERSTAND_CAI_NEXT_PROMPT,
      requires_confirmation: true,
      tool: 'get_current_acquisition_intelligence',
      credits: 8,
    },
  ];
}

const STOP = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'shall', 'will', 'must',
  'have', 'been', 'been', 'services', 'service', 'support', 'contract', 'contracts',
  'government', 'federal', 'department', 'agency', 'office', 'program', 'provide',
  'including', 'related', 'other', 'such', 'their', 'them', 'into', 'onto', 'over',
  'under', 'about', 'after', 'before', 'between', 'through', 'during', 'without',
  'within', 'where', 'when', 'which', 'while', 'would', 'could', 'should', 'being',
  'been', 'were', 'was', 'are', 'is', 'a', 'an', 'of', 'to', 'in', 'on', 'or', 'as',
  'by', 'at', 'it', 'its', 'not', 'no', 'all', 'any', 'per', 'via',
]);

function tokenize(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().match(/[a-z][a-z0-9-]{2,}/g) || []) {
    if (STOP.has(raw)) continue;
    out.add(raw);
  }
  return out;
}

function excerptPlain(text: string | null | undefined, maxChars = 420): string[] {
  if (!text || !String(text).trim()) return [];
  // Skip SAM noticedesc link stubs — not body text.
  const t = String(text).trim();
  if (/^https?:\/\//i.test(t) && t.length < 200) return [];
  const cleaned = t.replace(/\s+/g, ' ').slice(0, 4000);
  const sentences = cleaned.split(/(?<=[.!?])\s+/).filter((s) => s.length > 40);
  const picks: string[] = [];
  let used = 0;
  for (const s of sentences.length ? sentences : [cleaned]) {
    if (used >= maxChars) break;
    const piece = s.slice(0, Math.min(280, maxChars - used)).trim();
    if (piece.length < 24) continue;
    picks.push(piece);
    used += piece.length;
    if (picks.length >= 3) break;
  }
  return picks;
}

/** Light theme tags from title + body — grounded tokens only, not invented claims. */
export function statedFocusFromText(title: string | null, body: string | null): string[] {
  const tokens = [...tokenize(`${title || ''} ${body || ''}`)];
  // Prefer longer / rarer-looking tokens from the title first.
  const titleToks = [...tokenize(title || '')];
  const ranked = [
    ...titleToks,
    ...tokens.filter((t) => !titleToks.includes(t)),
  ].filter((t) => t.length >= 4);
  const uniq: string[] = [];
  for (const t of ranked) {
    if (uniq.includes(t)) continue;
    uniq.push(t);
    if (uniq.length >= 8) break;
  }
  return uniq;
}

/**
 * Emphasize = agency research lines that share meaningful tokens with the opportunity text.
 * Deterministic overlap — never LLM. Empty overlap is an honest empty, not a fabricated pitch.
 * Phrasing is suggestion-status — never "the buyer actually wants / cares about".
 */
export function buildEmphasizeBullets(opts: {
  opportunityText: string;
  painPoints: string[];
  priorities: string[];
  max?: number;
}): string[] {
  const oppToks = tokenize(opts.opportunityText);
  if (oppToks.size === 0) return [];

  type Cand = { text: string; kind: 'pain_point' | 'priority'; score: number; hits: string[] };
  const cands: Cand[] = [];

  const scoreLine = (text: string, kind: Cand['kind']) => {
    const lineToks = [...tokenize(text)];
    const hits = lineToks.filter((t) => oppToks.has(t));
    if (hits.length === 0) return;
    // Prefer multi-token overlap and longer shared terms.
    const score = hits.reduce((s, h) => s + Math.min(h.length, 12), 0) + hits.length * 3;
    cands.push({ text, kind, score, hits: hits.slice(0, 4) });
  };

  for (const p of opts.painPoints) scoreLine(p, 'pain_point');
  for (const p of opts.priorities) scoreLine(p, 'priority');

  cands.sort((a, b) => b.score - a.score);
  const max = opts.max ?? 5;
  const out: string[] = [];
  for (const c of cands) {
    if (out.length >= max) break;
    const kindLabel = c.kind === 'pain_point' ? 'research theme' : 'research priority';
    const hitLabel = c.hits.join(', ');
    out.push(
      `Suggest emphasizing this ${kindLabel} (wording overlaps the notice: ${hitLabel}) — not a buyer fact: ` +
        `${c.text.slice(0, 200)}${c.text.length > 200 ? '…' : ''}`,
    );
  }
  return out;
}

type NoticeRow = {
  notice_id: string;
  solicitation_number: string | null;
  title: string | null;
  description: string | null;
  sow_text: string | null;
  department: string | null;
  sub_tier: string | null;
  naics_code: string | null;
  set_aside_code: string | null;
  set_aside_description: string | null;
  notice_type: string | null;
  response_deadline: string | null;
  ui_link: string | null;
  posted_date: string | null;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the notice read and the family resolver share this client
type NoticeClient = any;

async function loadNotice(noticeId: string): Promise<{ row: NoticeRow | null; degraded: boolean; client: NoticeClient | null }> {
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    return { row: null, degraded: true, client: null };
  }
  const client = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await client
    .from('sam_opportunities')
    .select(
      'notice_id, solicitation_number, title, description, sow_text, department, sub_tier, naics_code, set_aside_code, set_aside_description, notice_type, response_deadline, ui_link, posted_date',
    )
    .eq('notice_id', noticeId)
    .maybeSingle();
  if (error) {
    console.error('[understand_customer] notice load failed:', error.message);
    return { row: null, degraded: true, client };
  }
  return { row: (data as NoticeRow | null) ?? null, degraded: false, client };
}

export async function understandCustomer(
  input: UnderstandCustomerInput,
): Promise<UnderstandCustomerResult> {
  const noticeId = String(input.notice_id || '').trim() || null;
  const agencyHint = String(input.agency || '').trim() || null;

  let degraded = false;
  let notice: NoticeRow | null = null;
  let newer: NewerVersion | null = null;

  if (noticeId) {
    const loaded = await loadNotice(noticeId);
    notice = loaded.row;
    if (loaded.degraded) degraded = true;
    // Rule 9: the same "a newer amendment exists" disclosure lookup_solicitation gives (#3283). Never throws.
    if (notice && loaded.client) {
      newer = await findNewerVersion(
        { notice_id: notice.notice_id, solicitation_number: notice.solicitation_number, posted_date: notice.posted_date },
        { client: loaded.client as never },
      );
    }
  }

  const agencyNameRaw =
    agencyHint ||
    (notice?.department ? String(notice.department) : null) ||
    (notice?.sub_tier ? String(notice.sub_tier) : null);
  // SAM often stores "DEPT OF DEFENSE"; static intel keys use "Department of Defense".
  const agencyName = agencyNameRaw
    ? agencyNameRaw.replace(/^DEPT\.?\s+OF\s+/i, 'Department of ')
    : null;

  const bodyText = [notice?.description, notice?.sow_text].filter(Boolean).join('\n\n') || null;
  const excerpts = excerptPlain(bodyText);
  const stated_focus = statedFocusFromText(notice?.title ?? null, bodyText);

  const opportunitySays: UnderstandCustomerResult['the_opportunity_says'] = notice
    ? {
        status: 'grounded',
        notice_type: notice.notice_type,
        set_aside: notice.set_aside_description || notice.set_aside_code,
        naics_code: notice.naics_code,
        response_deadline: notice.response_deadline,
        excerpts,
        stated_focus,
        note:
          excerpts.length === 0
            ? 'Notice metadata is grounded; full body text was empty or only a SAM description link — stated_focus is from the title.'
            : null,
        ...(newer ? { newer_version: newer, newer_version_note: newerVersionNote(newer) } : {}),
      }
    : {
        status: noticeId ? (degraded ? 'unavailable' : 'empty') : 'empty',
        notice_type: null,
        set_aside: null,
        naics_code: null,
        response_deadline: null,
        excerpts: [],
        stated_focus: [],
        note: noticeId
          ? degraded
            ? 'Could not read sam_opportunities for this notice_id.'
            : `No SAM notice matched notice_id "${noticeId}".`
          : 'Pass notice_id from find_opportunities (open_now item) so “the opportunity says” can be grounded.',
      };

  let agencyBlock: UnderstandCustomerResult['broader_agency_research_shows'] = {
    status: 'empty',
    agency_name: null,
    pain_points: [],
    cited_findings: [],
    withheld_unsourced: 0,
    priorities: [],
    gao_reports: [],
    spending_patterns: [],
    sources: [],
    note: agencyName
      ? null
      : 'No agency on the notice or input — broader research cannot run without a buyer name.',
  };

  if (agencyName) {
    try {
      // SAM department strings like "DEPT OF DEFENSE" miss the static JSON exact key.
      // Resolve canonical name via getAgency, then fall back to normalizeAgencyKey.
      let researchKey = agencyName;
      try {
        const resolved = await getAgency(agencyName);
        if (resolved?.name) researchKey = resolved.name;
      } catch {
        /* keep agencyName */
      }
      const key = normalizeAgencyKey(researchKey) || researchKey;
      let intel = await getUnifiedAgencyIntelligence(researchKey);
      const primaryHasCited = intel ? citedAgencyFindings(intel).cited_findings.length > 0 : false;
      // #3049 item 4: a truthy failure object (sourcedReadFailed) from the primary lookup must not short-circuit
      // the normalized-name fallback, which may return cited findings. Keep sourcedReadFailed if fallback also has none.
      if (key !== researchKey && (!intel || (intel.sourcedReadFailed && !primaryHasCited))) {
        try {
          const fallback = await getUnifiedAgencyIntelligence(key);
          if (!intel) {
            intel = fallback;
          } else if (fallback) {
            const fallbackHasCited = citedAgencyFindings(fallback).cited_findings.length > 0;
            if (fallbackHasCited) {
              intel = {
                ...fallback,
                priorities: fallback.priorities.length ? fallback.priorities : intel.priorities,
                legacyReadFailed: fallback.legacyReadFailed || intel.legacyReadFailed,
              };
            } else {
              intel = {
                ...intel,
                priorities: intel.priorities.length ? intel.priorities : fallback.priorities,
                painPoints: intel.painPoints.length ? intel.painPoints : fallback.painPoints,
                painPointCitations: intel.painPointCitations?.length ? intel.painPointCitations : fallback.painPointCitations,
                gaoReports: intel.gaoReports.length ? intel.gaoReports : fallback.gaoReports,
                spendingPatterns: intel.spendingPatterns.length ? intel.spendingPatterns : fallback.spendingPatterns,
                sources: [...new Set([...intel.sources, ...fallback.sources])],
                historicalGaoWithheld: ((intel.historicalGaoWithheld ?? 0) + (fallback.historicalGaoWithheld ?? 0)) || undefined,
                sourcedReadFailed: true,
                legacyReadFailed: intel.legacyReadFailed || fallback.legacyReadFailed,
              };
            }
          }
        } catch (fallbackErr) {
          console.error('[understand_customer] fallback agency research failed:', fallbackErr);
        }
      }
      // Stale legacy GAO is withheld upstream; say so, so an empty gao_reports is never
      // read as "GAO has found nothing about this buyer".
      const withheldGao = intel?.historicalGaoWithheld ?? 0;
      const withheldNote = withheldGao > 0
        ? ` ${withheldGao} legacy GovInfo GAO item(s) withheld as historical (published more than ` +
          `${LEGACY_GAO_MAX_AGE_YEARS} years ago) — not current findings. No current GAO row here does not ` +
          'establish that GAO has no current findings.'
        : '';
      const findings = intel ? citedAgencyFindings(intel) : { pain_points: [], cited_findings: [], withheld_unsourced: 0 };
      const legacyReadFailed = Boolean(intel?.legacyReadFailed);
      if (legacyReadFailed) degraded = true;
      const withheldIncomplete = Boolean(intel?.sourcedReadFailed) || legacyReadFailed;
      // #3049 item 2: whenever the cited-findings or legacy GovInfo read failed, never report withheld_unsourced as
      // an exact count (or 0): unknown (null) when 0 were observed, or an explicit lower bound ("at least N") when > 0.
      const disclosedWithheld = withheldIncomplete
        ? (findings.withheld_unsourced > 0 ? findings.withheld_unsourced : null)
        : findings.withheld_unsourced;
      const withheldLowerBound = withheldIncomplete && disclosedWithheld !== null;
      const failureReasons = [
        intel?.sourcedReadFailed ? 'cited-findings read failed' : null,
        legacyReadFailed ? 'legacy GovInfo read failed' : null,
      ].filter(Boolean).join(' and ');
      const withheldUnsourcedNote = disclosedWithheld
        ? withheldLowerBound
          ? ` At least ${disclosedWithheld} unsourced claim(s) withheld (no GAO or Inspector General citation; ${failureReasons}, so unread records may exist); do not state them as the buyer's pain points.`
          : ` ${disclosedWithheld} unsourced claim(s) withheld (no GAO or Inspector General citation); do not state them as the buyer's pain points.`
        : legacyReadFailed
          ? ' Legacy GovInfo read failed, so the count of withheld unsourced claims is unknown (not zero).'
          : '';
      const withheldMeta = {
        withheld_unsourced: disclosedWithheld,
        ...(withheldLowerBound ? { withheld_unsourced_lower_bound: true } : {}),
        ...(legacyReadFailed ? { legacy_read_failed: true } : {}),
      };
      if (intel?.sourcedReadFailed && !findings.cited_findings.length) {
        // The cited-findings read FAILED: no finding is unknown, never "none on file". Priorities still show.
        degraded = true;
        agencyBlock = {
          status: 'unavailable',
          agency_name: intel.agencyName || researchKey || agencyName,
          pain_points: [],
          cited_findings: [],
          ...withheldMeta,
          priorities: (intel.priorities || []).slice(0, 8),
          gao_reports: [],
          spending_patterns: (intel.spendingPatterns || []).slice(0, 5),
          sources: intel.sources || [],
          note: `Cited GAO / Inspector General findings are UNAVAILABLE for this call (the reader failed), not none: say they could not be checked, and state no pain point.${withheldUnsourcedNote}${withheldNote}`,
        };
      } else if (intel && (findings.cited_findings.length || intel.priorities.length)) {
        agencyBlock = {
          status: 'grounded',
          agency_name: intel.agencyName || researchKey || agencyName,
          pain_points: findings.pain_points.slice(0, 8),
          cited_findings: findings.cited_findings.slice(0, 8),
          ...withheldMeta,
          priorities: (intel.priorities || []).slice(0, 8),
          // Legacy GovInfo titles carry no report link; they are counted in withheld_unsourced instead.
          gao_reports: [],
          spending_patterns: (intel.spendingPatterns || []).slice(0, 5),
          sources: intel.sources || [],
          note:
            "Mindy curated intel (static + agency_intelligence DB) — research indication, NOT an official agency statement. " +
            'Do not headline this as what the customer "actually cares about." Pain points are only cited GAO / Inspector General findings (see cited_findings for report number, date and link).' +
            withheldUnsourcedNote + withheldNote,
        };
      } else {
        agencyBlock = {
          status: 'empty',
          agency_name: researchKey || agencyName,
          pain_points: [],
          cited_findings: [],
          ...withheldMeta,
          priorities: [],
          gao_reports: [],
          spending_patterns: [],
          sources: [],
          note: `No cited GAO or Inspector General finding and no priorities on file for "${researchKey || agencyName}"; do not state a pain point.${withheldUnsourcedNote}${withheldNote}`,
        };
      }
    } catch (err) {
      degraded = true;
      console.error('[understand_customer] agency research failed:', err);
      agencyBlock = {
        status: 'unavailable',
        agency_name: agencyName,
        pain_points: [],
        cited_findings: [],
        // Nothing could be checked: the withheld count is UNKNOWN, never 0.
        withheld_unsourced: null,
        priorities: [],
        gao_reports: [],
        spending_patterns: [],
        sources: [],
        note: 'Agency research errored — retry; do not invent pain points.',
      };
    }
  }

  const oppCorpus = [notice?.title, bodyText, ...(stated_focus || [])].filter(Boolean).join(' ');
  const bullets = buildEmphasizeBullets({
    opportunityText: oppCorpus,
    painPoints: agencyBlock.pain_points,
    priorities: agencyBlock.priorities,
  });

  const emphasize: UnderstandCustomerResult['what_that_suggests_you_emphasize'] =
    opportunitySays.status === 'grounded' && agencyBlock.status === 'grounded'
      ? bullets.length
        ? {
            status: 'grounded',
            bullets,
            method: 'token_overlap_opportunity_vs_agency_research',
            note:
              'Derived positioning suggestions from notice×research overlap. Soften inferences ' +
              '("may be more persuasive…") — never "they are looking for X" as buyer fact. ' +
              'Do not lead with set-aside unless this opportunity’s own evidence makes socioeconomic status material.',
          }
        : {
            status: 'empty',
            bullets: [],
            method: 'token_overlap_opportunity_vs_agency_research',
            note:
              'Agency research is on file, but no clear wording overlap with this notice. Lead with the opportunity’s stated requirements; do not invent a pitch from agency research alone.',
          }
      : {
          status:
            opportunitySays.status === 'unavailable' || agencyBlock.status === 'unavailable'
              ? 'unavailable'
              : 'empty',
          bullets: [],
          method: 'token_overlap_opportunity_vs_agency_research',
          note: 'Need both a grounded opportunity and grounded agency research before emphasize bullets can fire.',
        };

  const has_opportunity = opportunitySays.status === 'grounded';
  const has_agency_research = agencyBlock.status === 'grounded';
  const grounded = has_opportunity || has_agency_research;

  const presentation: UnderstandCustomerResult['presentation'] = {
    sections: {
      opportunity: {
        display_title: 'What we can verify from this opportunity/buyer',
        provenance: has_opportunity ? 'sam_notice' : 'unavailable',
        provenance_label: has_opportunity
          ? 'Grounded in the SAM notice (title, type, set-aside, excerpts).'
          : 'No specific opportunity anchored — do not invent solicitation requirements.',
      },
      research: {
        display_title: "What broader Mindy research indicates",
        provenance: has_agency_research ? 'mindy_curated_intel' : 'unavailable',
        provenance_label: has_agency_research
          ? "Mindy curated research — not an official agency statement; say so before listing items."
          : agencyBlock.status === 'unavailable'
            // An outage is not "nothing on file": say the findings could not be checked (priorities may still show).
            ? 'Broader agency research is partly UNAVAILABLE this call (the cited-findings read failed): say GAO / Inspector General findings could not be checked; any priorities shown are Mindy curated research.'
            : 'No broader agency research on file for this buyer.',
      },
      emphasize: {
        display_title: 'What that suggests you emphasize',
        provenance: 'derived_suggestion_not_buyer_fact',
        provenance_label:
          'Positioning suggestions derived from the sections above — not buyer evaluation facts.',
      },
    },
    host_rules: [
      'Present the three sections under presentation.sections.*.display_title — never "what they actually care about" for curated research.',
      'State each section’s provenance_label before the bullets/claims in that section.',
      'Do not draft outreach email, name set-aside-first, or auto-run PATHWAY/Talent tools in this turn.',
      'After the package, offer _next (what changed about how they buy) and wait — do not ask "what is your set-aside?" as the UNDERSTAND closer.',
      ...(newer
        ? ['the_opportunity_says.newer_version is set: say newer_version_note plainly first. This notice is an older version — never present its response_deadline as the current deadline; offer to show the newer version (lookup_solicitation with confirm_notice_id = newer_version.notice_id).']
        : []),
    ],
  };

  // Opportunity note: provenance up front when grounded
  if (opportunitySays.status === 'grounded' && !opportunitySays.note) {
    opportunitySays.note =
      'Verified from this SAM notice only — not broader agency research.';
  }

  return {
    customer: {
      notice_id: notice?.notice_id ?? noticeId,
      solicitation_number: notice?.solicitation_number ?? null,
      title: notice?.title ?? null,
      agency: agencyBlock.agency_name || agencyName,
      sub_agency: notice?.sub_tier ?? null,
      sam_url: notice?.ui_link ?? (notice?.notice_id ? `https://sam.gov/opp/${notice.notice_id}/view` : null),
    },
    presentation,
    the_opportunity_says: opportunitySays,
    broader_agency_research_shows: agencyBlock,
    what_that_suggests_you_emphasize: emphasize,
    _next: grounded ? buildUnderstandNext() : [],
    _meta: {
      grounded,
      degraded,
      has_opportunity,
      has_agency_research,
      journey: 'understand',
      next_outputs_not_yet: ['capability_statement', 'response', 'meeting_brief'],
    },
  };
}
