/**
 * MCP tool: search_federal_contacts — the named people at a federal BUYING OFFICE
 * (contracting officers, contract specialists, small-business POCs), anchored on the
 * office's DoDAAC so a DoD sub-agency returns ITS people, not the whole-DoD firehose.
 * This is "nobody hands you the customer" made literal — the actual humans to email.
 *
 * Wraps the shared src/lib/gov-contacts/contact-roster.ts (Supabase read, no LLM).
 * The agency's OSBP small-business contact is prepended as the front door. Honest:
 * grounded=false = no matching contacts (not an invented POC) — unless degraded=true, which means
 * the lookup failed/timed out and the answer is UNKNOWN (never "zero"); _meta.anchor tells you
 * whether the roster is office-precise ('dodaac'/'agency-dodaac') or a broad department
 * preview ('department'). tier: metered, credits: 15. `_ai_hint` OFF by default.
 */
import { queryFederalContacts, type FederalContact } from '@/lib/gov-contacts/contact-roster';
import { mcpFlags } from '@/lib/mcp/flags';

export interface FederalContactsToolInput {
  agency?: string;
  dodaac?: string;
  office?: string;
  role?: string;
  search?: string;
  limit?: number;
}

export interface FederalContactsToolResult {
  contacts: FederalContact[];
  _ai_hint?: { summary: string; how_to_use: string; key_caveats: string[] };
  _meta: {
    grounded: boolean;
    degraded: boolean;
    anchor: 'office-code' | 'dodaac' | 'agency-dodaac' | 'department' | 'search' | 'none';
    count: number;
    emailable_count: number;
    total: number;
    /** Returned contacts at M&O / national-lab contractor purchasing offices (not federal COs). Present only when > 0. */
    mo_contractor_count?: number;
    /** Why the source could not answer (e.g. a statement timeout). Present only when degraded. */
    degraded_reason?: string;
  };
}

export async function searchFederalContacts(input: FederalContactsToolInput): Promise<FederalContactsToolResult> {
  const res = await queryFederalContacts({
    agency: input.agency,
    dodaac: input.dodaac,
    office: input.office,
    role: input.role,
    search: input.search,
    limit: input.limit,
  });

  // A degraded lookup (timeout / query error) is UNKNOWN, never an empty grounded roster:
  // grounded stays false so runMeteredTool's degraded+ungrounded rule does not bill it, and the
  // agent must not tell the user "this office has no contacts" (W912PL has 182 — the query
  // timed out, it did not come back empty).
  const grounded = !res.degraded && res.contacts.length > 0;
  const officePrecise = res.anchor === 'dodaac' || res.anchor === 'agency-dodaac' || res.anchor === 'office-code';

  const moCount = res.moContractorCount ?? res.contacts.filter((c) => c.buyer_type === 'mo_contractor').length;
  const result: FederalContactsToolResult = {
    contacts: res.contacts,
    _meta: {
      grounded,
      degraded: res.degraded,
      anchor: res.anchor,
      count: res.contacts.length,
      emailable_count: res.emailableCount,
      total: res.total,
      ...(moCount > 0 ? { mo_contractor_count: moCount } : {}),
      ...(res.degraded
        ? { degraded_reason: res.trace.filter(Boolean).slice(-1)[0] || 'contacts source unavailable' }
        : {}),
    },
  };

  if (mcpFlags.aiHint) {
    const named = res.contacts.find((c) => c.contact_email);
    const moNote = moCount > 0
      ? ` ${moCount} contact(s) are M&O contractor procurement (contractor-operated national-lab purchasing offices, buyer_type="mo_contractor"), not federal contracting officers — label them as contractor-operated.`
      : '';
    result._ai_hint = {
      summary: res.degraded
        ? 'The contacts lookup failed or timed out — temporarily unavailable, NOT "no contacts". Retry; do not tell the user this office has no people.'
        : res.anchor === 'none'
        ? 'Provide an agency/command name, a 6-char DoDAAC, or a search term — nothing to look up.'
        : !grounded
        ? 'No contacts matched. Try the parent command, a DoDAAC if you have one, or drop the role filter.'
        : officePrecise
        ? `${res.contacts.length} contact(s) at this office (${res.anchor === 'dodaac' ? 'DoDAAC-anchored' : res.anchor === 'office-code' ? 'office-code anchored' : 'agency DoDAAC codes'}), ${res.emailableCount} emailable${named ? ` — e.g. ${named.contact_fullname} (${named.role || 'POC'})` : ''}.${moNote}`
        : `${res.contacts.length} contact(s) via a department-wide match (no DoDAAC path) — these may span multiple offices; ${res.emailableCount} emailable.${moNote}`,
      how_to_use:
        'The OSBP row (is_osbp=true) is the small-business front door — start there, then federal Contracting Officers / Contract Specialists. Present any buyer_type="mo_contractor" rows as "M&O contractor procurement" (a prime contractor\'s lab purchasing office, not a federal CO). Only email contacts with a real address; a null email means no public address (do not guess one).',
      key_caveats: [
        'anchor="dodaac"/"office-code"/"agency-dodaac" = office-precise; anchor="department" = a broad department preview (when no office code is supplied) that may mix offices — say which you got.',
        'Overseas offices are intentionally filtered out (a US small business will not bid them). POC data is from SAM solicitations and can lag staff changes.',
        ...(moCount > 0 ? ['M&O / national-lab rows (buyer_type="mo_contractor") are contractor-operated purchasing offices buying under prime contracts, not federal government contracting officers.'] : []),
      ],
    };
  }
  return result;
}
