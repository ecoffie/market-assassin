/**
 * MRR §16 Conclusions and Recommendations (MRR-06).
 *
 * The template asks for recommendations on five things. Mindy generates the three it can support with cited evidence:
 *
 *   1. Category Management opportunities and existing contract vehicles — base IDVs under the requirement's NAICS from
 *      search_idv_contracts (USASpending), each with its id, holder, agency, end date and a link. Built first.
 *   2. Acquisition strategy — restated from the report's own evidence (§12 set-aside assessment, the vehicles above),
 *      never a new determination.
 *   3. Relevant risks for source selection — incumbent strength (§9 predecessor), concentration (one holder with half of
 *      the §9 awards), thin competition (§12 capable count, §9 offers received), each only when the evidence exists.
 *
 * The other five are the contracting officer's and are marked "KO-owned — not generated": improvements to technical /
 * performance documents, specific terms & conditions, OCI concerns, intellectual property, GFM/GFE/GFI/GFP.
 * Nothing here invents a value: a failed lookup is Unknown, an empty grounded lookup is a measured zero.
 */
import { callTool } from './mindy-client';
import { evidence, measuredZero, unknown, value } from './grounding';
import type { EvidenceRef, GroundedField, Requirement } from './types';
import type { ToolCall } from './mindy-client';
import type { Section9 } from './section-9-history';
import type { Section12 } from './section-12-rule-of-two';
import type { Section15 } from './section-15-intel';

export interface VehicleRow {
  awardId: string;
  holder: string;
  agency: string;
  endDate: string | null;
  ceiling: number | null;
  url: string | null;
}

export interface Section16 {
  vehicles: GroundedField<string>;
  vehicleRows: VehicleRow[];
  acquisitionStrategy: GroundedField<string>;
  sourceSelectionRisks: GroundedField<string>;
  /** §15's measured share, stated as a fact. No share threshold is defined, so this is not a risk. */
  measuredConcentration: GroundedField<string>;
  /** The template items Mindy does not generate (the contracting officer's). */
  koOwned: string[];
  limitations: string[];
  calls: ToolCall[];
}

/** How many vehicles to list (the tool is asked for this many; ordering is the tool's). */
export const SECTION16_VEHICLE_LIMIT = 10;

export const KO_OWNED_ITEMS = [
  'Improvements to the Government’s technical/performance documents',
  'Specific terms & conditions',
  'OCI concerns',
  'Intellectual property considerations',
  'GFM/GFE/GFI/GFP concerns',
] as const;

const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/**
 * Pure: the vehicle rows from a search_idv_contracts result, dropping vehicles that already ended (before `today`).
 * A base IDV's ordering end is its Last Date to Order: USASpending reports End Date as null for IDVs. A row with
 * neither date is kept, but nothing calls it active.
 */
export function vehicleRowsFrom(result: unknown, today: string): VehicleRow[] {
  const contracts = (result as { contracts?: unknown })?.contracts;
  if (!Array.isArray(contracts)) return [];
  const rows: VehicleRow[] = [];
  for (const c of contracts as Array<Record<string, unknown>>) {
    const awardId = str(c.awardId) || str(c.generatedId);
    if (!awardId) continue;
    const endDate = str(c.endDate) || str(c.lastDateToOrder) || null;
    if (endDate && endDate.slice(0, 10) < today) continue;
    const amount = c.awardAmount;
    rows.push({
      awardId,
      holder: str(c.recipientName) || 'Holder not reported',
      agency: [str(c.subAgency), str(c.agency)].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(' / ') || 'Agency not reported',
      endDate,
      // null = not reported, never $0 (rule 5).
      ceiling: typeof amount === 'number' && Number.isFinite(amount) && amount > 0 ? amount : null,
      url: str(c.usaSpendingUrl) || null,
    });
  }
  return rows.slice(0, SECTION16_VEHICLE_LIMIT);
}

/** The first sentence. A period inside INC., LLC., or a decimal does not end it. */
export function firstSentence(t: string): string {
  const abbrev = /(?:\b(?:Inc|LLC|Corp|Co|Ltd|Jr|Sr|Mr|Mrs|Ms|Dr)|U\.S|L\.L\.C)\.$/i;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (ch !== '.' && ch !== '!' && ch !== '?') continue;
    if (ch === '.' && (abbrev.test(t.slice(0, i + 1)) || (/\d$/.test(t.slice(0, i)) && /^\d/.test(t.slice(i + 1))))) continue;
    const next = t.slice(i + 1);
    if (next === '' || /^\s/.test(next)) return t.slice(0, i + 1).trim();
  }
  const out = t.trim();
  return /[.!?]$/.test(out) ? out : `${out}.`;
}

export interface BuildSection16Opts {
  /** "Today" for the active-vehicle filter (tests). */
  now?: Date;
}

export async function buildSection16(
  req: Requirement,
  primaryNaics: string | undefined,
  s9: Section9,
  s12: Section12,
  s15: Section15,
  opts?: BuildSection16Opts,
): Promise<Section16> {
  const calls: ToolCall[] = [];
  const limitations: string[] = [];
  const today = (opts?.now ?? new Date()).toISOString().slice(0, 10);
  const naics = primaryNaics ?? req.naics;
  const sectionEv = evidence('MRR §16 Conclusions and Recommendations', { naics: naics ?? null, agency: req.agency ?? null });

  // ---- 1. Existing contract vehicles (built first) ----
  let vehicles: GroundedField<string>;
  let vehicleRows: VehicleRow[] = [];
  if (!naics) {
    vehicles = unknown('Not searched: no NAICS code was provided, so existing contract vehicles were not looked up.', [sectionEv]);
  } else {
    const psc = req.psc?.trim() || undefined;
    const args: Record<string, unknown> = {
      naics,
      // The requirement's PSC, as §15 uses it. NAICS alone returns construction A-E vehicles for an engineering
      // support requirement.
      ...(psc ? { psc } : {}),
      ...(req.agency ? { agency: req.agency } : {}),
      search_type: 'idv',
      limit: SECTION16_VEHICLE_LIMIT,
    };
    const call = await callTool('search_idv_contracts', args);
    calls.push(call);
    const meta = (call.result as { _meta?: { grounded?: boolean; degraded?: boolean; total?: number | null } } | undefined)?._meta;
    if (!call.ok) {
      vehicles = unknown("Couldn't look up existing contract vehicles: the contract-vehicle search did not complete. This is not a finding that none exist.", [call.evidence]);
    } else if (meta?.degraded) {
      vehicles = unknown("Couldn't look up existing contract vehicles: the contract-vehicle search returned incomplete data. This is not a finding that none exist.", [call.evidence]);
    } else {
      vehicleRows = vehicleRowsFrom(call.result, today);
      const scope = `NAICS ${naics}${psc ? ` and PSC ${psc}` : ''}${req.agency ? ` awarded by ${req.agency}` : ''}`;
      const returned = (call.result as { contracts?: unknown; has_next_page?: unknown })?.contracts;
      const returnedCount = Array.isArray(returned) ? returned.length : 0;
      const hasNextPage = (call.result as { has_next_page?: unknown })?.has_next_page;
      // Exhaustive only when the tool explicitly says there is no next page. A missing flag is
      // unknown, including a full page: the live search used to publish that omission as false.
      const exhaustive = hasNextPage === false;
      if (vehicleRows.length === 0) {
        vehicles = Array.isArray(returned) && meta?.grounded === true && returnedCount === 0
          ? measuredZero<string>(`No base contract vehicles (IDIQ/GWAC/BPA) were found for ${scope} in USASpending. Category Management schedules not recorded there (e.g. GSA MAS orders) were not searched.`, call.evidence)
          : Array.isArray(returned) && returnedCount > 0 && exhaustive && meta?.grounded === true
            ? measuredZero<string>(`No active base contract vehicles (IDIQ/GWAC/BPA) were found for ${scope} in USASpending: all ${returnedCount} returned have ended. Category Management schedules not recorded there (e.g. GSA MAS orders) were not searched.`, call.evidence)
            : returnedCount > 0
              ? unknown(
                `The first ${returnedCount} contract vehicles returned for ${scope} have ended, ` +
                  (hasNextPage === true
                    ? 'and more exist, so active vehicles are not established.'
                    : 'and the search did not report whether more vehicles exist, so active vehicles are not established.'),
                [call.evidence],
              )
              : unknown(`The contract-vehicle search returned no base vehicles for ${scope}, and did not confirm the result, so whether any exist is not established. GSA MAS and other Category Management solutions were not searched.`, [call.evidence]);
      } else {
        const list = vehicleRows.map((v) =>
          `${v.awardId} held by ${v.holder} (${v.agency})` +
          `${v.endDate ? `, ordering period ends ${v.endDate.slice(0, 10)}` : ', ordering end date not reported'}` +
          `${v.ceiling !== null ? `, reported value ${money(v.ceiling)}` : ', value not reported'}`,
        );
        const undated = vehicleRows.filter((v) => v.endDate === null).length;
        const plural = vehicleRows.length === 1 ? '' : 's';
        const headline = undated === 0
          ? `${vehicleRows.length} active base contract vehicle${plural} (IDIQ/GWAC/BPA) under ${scope}`
          : `${vehicleRows.length} base contract vehicle${plural} (IDIQ/GWAC/BPA) under ${scope} not shown as ended ` +
            `(${undated} with no reported ordering end date, so whether ${undated === 1 ? 'it is' : 'they are'} still open is not established)`;
        vehicles = value(
          headline +
            `${hasNextPage === false ? '' : ' (more vehicles may exist beyond this page)'}` +
            ` could be considered before a new standalone contract: ${list.join('; ')}.` +
            ' Whether this office may order from each vehicle (multi-agency or single-agency, scope, remaining ceiling) is not established here; confirm it in the vehicle\'s ordering guide.',
          call.evidence,
        );
      }
    }
    limitations.push('Existing vehicles come from USASpending base IDV records (IDIQ/GWAC/BPA). GSA Schedule (MAS) and other Category Management solutions not recorded there were not searched.');
  }

  // ---- 2. Acquisition strategy: restated from the report's own evidence, never a new determination ----
  const strategyParts: string[] = [];
  const strategyEv: EvidenceRef[] = [];
  // §12's set-aside ASSESSMENT (MRR-01) when present, else its recommendation.
  const s12Finding = (s12 as Section12 & { assessment?: GroundedField<string> }).assessment ?? s12.recommendation;
  if (s12Finding.state === 'value') {
    strategyParts.push(`Small-business set-aside (from §12): ${firstSentence(s12Finding.value)}`);
    strategyEv.push(s12Finding.evidence);
  }
  if (vehicles.state === 'value') {
    const active = vehicleRows.filter((v) => v.endDate !== null).length;
    strategyParts.push(active > 0
      ? `Existing vehicles (above): ${active} active base vehicle${active === 1 ? '' : 's'} may allow an order instead of a new contract, subject to ordering eligibility.`
      : `Existing vehicles (above): ${vehicleRows.length} base vehicle${vehicleRows.length === 1 ? '' : 's'} with no reported ordering end date may allow an order only if still open, subject to ordering eligibility.`);
    strategyEv.push(vehicles.evidence);
  }
  const acquisitionStrategy: GroundedField<string> = strategyParts.length
    ? value(strategyParts.join(' '), strategyEv[0])
    : unknown('Not established on this evidence: neither the §12 set-aside assessment nor an existing-vehicle search produced a sourced finding to base a strategy on.', [sectionEv]);
  limitations.push('§16 acquisition strategy restates findings from §12 and this section; it is not a strategy decision. Commercial acquisition, sole source, and 8(a) direct award are the contracting officer\'s determinations.');

  // ---- 3. Source-selection risks: only the ones the evidence shows ----
  const risks: string[] = [];
  const riskEv: EvidenceRef[] = [];
  if (s9.predecessorStatus === 'established' && s9.predecessor.state === 'value') {
    risks.push(`Incumbent: ${firstSentence(s9.predecessor.value)} An incumbent's knowledge of the work can thin competition, a factor the contracting officer may weigh in source selection.`);
    riskEv.push(s9.predecessor.evidence);
  }
  // §15's share is a measured fact. The spec names supplier concentration as a risk and does not
  // define a share that makes one, so the percentage is not labeled a risk. The §9 half-of-awards
  // rule below is the threshold that does.
  const measuredConcentration: GroundedField<string> = s15.supplierConcentration.state === 'value'
    ? value(s15.supplierConcentration.value, s15.supplierConcentration.evidence)
    : unknown('Supplier concentration was not established from §15.', [sectionEv]);
  // Concentration among the buyer-history awards (§9): one holder with at least half of 3+ awards.
  const holders = new Map<string, number>();
  for (const a of s9.awards) if (a.recipient.state === 'value') holders.set(a.recipient.value, (holders.get(a.recipient.value) ?? 0) + 1);
  const awardTotal = [...holders.values()].reduce((x, y) => x + y, 0);
  const top = [...holders.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))[0];
  if (top && awardTotal >= 3 && top[1] * 2 >= awardTotal) {
    risks.push(`Concentration: ${top[0]} holds ${top[1]} of the ${awardTotal} §9 buyer-history awards listed.`);
    const ev = s9.awards.find((a) => a.recipient.state === 'value' && a.recipient.value === top[0])?.recipient;
    if (ev && ev.state === 'value') riskEv.push(ev.evidence);
  }
  // MRR-01 scope guard (Reviewer B, #2872): a state-scoped supplier count is not market-wide, so say so inline.
  const stateScoped = !!req.place_of_performance_state;
  if (s12.capableFamilyCount.state === 'value' && s12.capableFamilyCount.value < 2) {
    risks.push(
      `Thin competition: only ${s12.capableFamilyCount.value} capable small-business parent compan${s12.capableFamilyCount.value === 1 ? 'y was' : 'ies were'} counted in §12` +
        (stateScoped ? ` (scope: ${s12.scopeLabel}; not market-wide).` : '.'),
    );
    riskEv.push(s12.capableFamilyCount.evidence);
  }
  // NOT COMPETED IS NOT ONE BIDDER (competition playbook; Reviewer B, #2872): a not-competed award usually reports one
  // offer, so it is counted separately, never as a competed award that drew a single bid.
  const NOT_COMPETED = /\bnot competed\b|not available for competition|non-competitive/i;
  const withOffers = s9.awards.filter((a) => a.offerors.state === 'value' || a.offerors.state === 'true_zero');
  const notCompeted = withOffers.filter((a) => a.procurementMethod.state === 'value' && NOT_COMPETED.test(a.procurementMethod.value));
  const competed = withOffers.filter((a) => !notCompeted.includes(a));
  const single = competed.filter((a) => (a.offerors as { value: number }).value <= 1);
  if (single.length > 0) {
    risks.push(`Thin competition: ${single.length} of the ${competed.length} competed §9 award${competed.length === 1 ? '' : 's'} with a reported offer count received one offer or none.`);
    const o = single[0].offerors;
    if (o.state === 'value' || o.state === 'true_zero') riskEv.push(o.evidence);
  }
  if (notCompeted.length > 0) {
    risks.push(`${notCompeted.length} of the ${withOffers.length} §9 award${withOffers.length === 1 ? '' : 's'} with a reported offer count ${notCompeted.length === 1 ? 'was' : 'were'} awarded without competition.`);
    const m = notCompeted[0].procurementMethod;
    if (m.state === 'value') riskEv.push(m.evidence);
  }
  const sourceSelectionRisks: GroundedField<string> = risks.length
    ? value(risks.join(' '), riskEv[0])
    : unknown('No evidence-based source-selection risk was established: the report found no confirmed incumbent and no thin-competition signal. This is not a finding that there are no risks.', [sectionEv]);

  return {
    vehicles,
    vehicleRows,
    acquisitionStrategy,
    sourceSelectionRisks,
    measuredConcentration,
    koOwned: [...KO_OWNED_ITEMS],
    limitations,
    calls,
  };
}
