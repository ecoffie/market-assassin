/**
 * Agency scope for the SAM events read (search_federal_events and every app caller of
 * queryFederalEvents).
 *
 * The old filter ORed `%term%` (ILIKE substring) over agency, inferred_office and inferred_subagency,
 * so an agency filter over-matched:
 *   - "VA" (no alias resolution, key "VA") matched any office containing the letters VA: NAVAL ...,
 *     SAVANNAH DISTRICT, NAVAIR.
 *   - "Department of Energy" (key ENERGY) matched the DLA ENERGY office under DEPT OF DEFENSE.
 *
 * Now:
 *   1. Abbreviations resolve through src/data/agency-aliases.json ("VA" → Department of Veterans Affairs).
 *   2. A department-level request matches the department column (`agency`) only, so an office whose
 *      name merely contains the department's word ("DLA ENERGY") is not pulled in.
 *   3. Everything is matched on word boundaries (Postgres `\m...\M`), never as a substring.
 * Recall for a sub-agency ("Navy", "Air Force", "DLA") still spans all three columns.
 */
import aliasData from '@/data/agency-aliases.json';
import { normalizeAgencyKey } from '@/lib/gov-contacts/agency-key';
import { imatchClause } from '@/lib/discovery/matcher';

const ALIASES = (aliasData as { aliases: Record<string, string> }).aliases;

/**
 * Department names as sam_events.agency stores them (the SAM "department" level), normalized with
 * the same key function the query uses. A request whose key is one of these is a department request.
 */
const DEPARTMENT_KEYS = new Set(
  [
    'DEPT OF DEFENSE', 'VETERANS AFFAIRS, DEPARTMENT OF', 'HEALTH AND HUMAN SERVICES, DEPARTMENT OF',
    'HOMELAND SECURITY, DEPARTMENT OF', 'COMMERCE, DEPARTMENT OF', 'GENERAL SERVICES ADMINISTRATION',
    'JUSTICE, DEPARTMENT OF', 'TRANSPORTATION, DEPARTMENT OF', 'INTERIOR, DEPARTMENT OF THE',
    'NATIONAL AERONAUTICS AND SPACE ADMINISTRATION', 'ENERGY, DEPARTMENT OF', 'AGRICULTURE, DEPARTMENT OF',
    'STATE, DEPARTMENT OF', 'TREASURY, DEPARTMENT OF THE', 'ENVIRONMENTAL PROTECTION AGENCY', 'LABOR, DEPARTMENT OF',
    'HOUSING AND URBAN DEVELOPMENT, DEPARTMENT OF', 'EDUCATION, DEPARTMENT OF', 'SOCIAL SECURITY ADMINISTRATION',
  ].map(normalizeAgencyKey),
);

export interface EventAgencyScope {
  /** Normalized key, restricted to [A-Z0-9& ] so it is safe inside a regex and a PostgREST filter. '' = none. */
  key: string;
  /** True when the request names a department: match the department column only. */
  departmentOnly: boolean;
}

export function resolveEventAgencyScope(input: string): EventAgencyScope {
  const raw = (input || '').trim();
  if (!raw) return { key: '', departmentOnly: false };
  const name = ALIASES[raw] ?? ALIASES[raw.toUpperCase()] ?? raw;
  const key = (normalizeAgencyKey(name) || normalizeAgencyKey(raw) || raw.toUpperCase())
    .toUpperCase()
    .replace(/[^A-Z0-9& ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return { key, departmentOnly: DEPARTMENT_KEYS.has(key) };
}

/** PostgREST `.or()` expression for sam_events rows in this agency scope ('' = no usable scope). */
export function eventAgencyOrClause(scope: EventAgencyScope): string {
  if (!scope.key) return '';
  const re = `\\m${scope.key}\\M`;
  const cols = scope.departmentOnly ? ['agency'] : ['agency', 'inferred_office', 'inferred_subagency'];
  return cols.map((c) => imatchClause(c, re)).join(',');
}
