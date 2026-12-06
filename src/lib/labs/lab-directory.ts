/**
 * National lab / FFRDC supplier directory (Eric, 2026-11-28): how a small business sells to a DOE national lab.
 *
 * Static, curated (src/data/national-lab-suppliers.json). Official lab or DOE pages only. Every published field is
 * { value, source_url, retrieved_on }; a field the lab does not publish is { value: null } and reads "not published" —
 * never filled in. No guessed personal emails. Coverage is stated ("N of 17 DOE labs").
 *
 * Non-DOE FFRDCs (2026-11-29): the 25 non-DOE entries on NSF NCSES's Master Government List of FFRDCs (Feb 2026), in
 * `ffrdcs`. Sources are NCSES or the FFRDC's / operator's own pages (`official_domains`). An entry with `unchecked` could
 * not be verified (the operator's site refused automated loading, or no page was found): its null fields read
 * "not verified", never "not published" — absence of evidence is not evidence the operator publishes nothing.
 *
 * Why it matters: M&O contractors (e.g. NTESS/Sandia, $44B) report no subawards to FSRS (measured 2026-11-28), so lab
 * buying is invisible in federal award data; the lab's own supplier portal is the channel.
 */
import data from '@/data/national-lab-suppliers.json';

export interface Sourced<T> {
  value: T | null; source_url: string | null; retrieved_on: string | null;
  /** Set when the page exists but could not be verified (e.g. refused automated loading): reads "not verified", never "not published". */
  unverified?: string;
}

export interface LabSupplierEntry {
  id: string;
  aliases: string[];
  name: Sourced<string>;
  state: Sourced<string>;
  operator: Sourced<string>;
  operator_uei: Sourced<string>;
  supplier_portal_url: Sourced<string>;
  registration_system: Sourced<string>;
  small_business_goal: Sourced<string>;
  small_business_office: Sourced<string>;
  top_naics: Sourced<string>;
  buying_rules: Sourced<string[]>;
  /** FFRDCs only: the sponsoring agency, from NCSES. */
  sponsor?: Sourced<string>;
  /** FFRDCs only: the FFRDC's or operator's own hosts; a non-.gov source must be one of these. */
  official_domains?: string[];
  /** FFRDCs only: why the supplier fields could not be verified. Null fields then read "not verified". */
  unchecked?: string;
}

export const LAB_FIELDS = [
  'name', 'state', 'operator', 'operator_uei', 'supplier_portal_url', 'registration_system',
  'small_business_goal', 'small_business_office', 'top_naics', 'buying_rules',
] as const;

/** The 17 DOE national laboratories (the denominator for coverage). */
export const DOE_LAB_COUNT = 17;

/** Non-DOE FFRDCs on NSF NCSES's Master Government List (February 2026). */
export const NSF_NON_DOE_FFRDC_COUNT = 25;

const DOC = data as { labs: LabSupplierEntry[]; ffrdcs: LabSupplierEntry[] };
export const LAB_ENTRIES: readonly LabSupplierEntry[] = DOC.labs;
export const FFRDC_ENTRIES: readonly LabSupplierEntry[] = DOC.ffrdcs;
const ALL_ENTRIES: readonly LabSupplierEntry[] = [...DOC.labs, ...DOC.ffrdcs];

const SUPPLIER_FIELDS = ['supplier_portal_url', 'registration_system', 'small_business_office', 'buying_rules'] as const;
const present = (f: Sourced<unknown> | undefined) => !!f && f.value != null && !(Array.isArray(f.value) && f.value.length === 0);
/** FFRDCs with at least one sourced supplier field (portal, registration, office or rules). */
export const FFRDC_WITH_SUPPLIER_DETAIL = FFRDC_ENTRIES.filter((e) => SUPPLIER_FIELDS.some((k) => present(e[k]))).length;

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** "how do I sell to Sandia" → the Sandia entry. Matches id, name or an alias as whole words. */
export function findLabs(query: string): LabSupplierEntry[] {
  const q = ` ${norm(query)} `;
  if (!q.trim()) return [];
  return ALL_ENTRIES.filter((l) =>
    [l.id, l.name.value || '', ...l.aliases].some((k) => { const n = norm(k); return n && q.includes(` ${n} `); }));
}

/** The answer shape for Ask Mindy: entries (unpublished fields marked), plus the coverage statement. */
export function labDirectoryAnswer(query: string | null | undefined): Record<string, unknown> {
  const generic = !query || (/\b(national )?labs?\b|ffrdcs?\b|laboratories|federally funded research/i.test(query) && findLabs(query).length === 0);
  // A generic "national labs" ask lists the DOE labs (as before); "FFRDC" or no query lists both.
  const wantsFfrdc = !query || /ffrdc|federally funded research/i.test(query);
  const hits = generic ? [...LAB_ENTRIES, ...(wantsFfrdc ? FFRDC_ENTRIES : [])] : findLabs(query || '');
  const isFfrdc = (l: LabSupplierEntry) => FFRDC_ENTRIES.includes(l);
  return {
    ok: true,
    coverage: `${LAB_ENTRIES.length} of ${DOE_LAB_COUNT} DOE national labs (official lab or DOE pages only), and ${FFRDC_ENTRIES.length} of ${NSF_NON_DOE_FFRDC_COUNT} non-DOE FFRDCs on NSF's Master Government List (February 2026), ${FFRDC_WITH_SUPPLIER_DETAIL} of them with sourced supplier details.`,
    matched: hits.length,
    labs: hits.map((l) => {
      const missing = l.unchecked ? 'not verified' : 'not published';
      const fields: readonly (keyof LabSupplierEntry)[] = isFfrdc(l) ? [...LAB_FIELDS, 'sponsor'] : LAB_FIELDS;
      return {
        id: l.id,
        kind: isFfrdc(l) ? 'ffrdc' : 'doe_national_lab',
        ...(l.unchecked ? { unchecked: l.unchecked } : {}),
        ...Object.fromEntries(fields.map((k) => {
          const f = l[k] as Sourced<unknown> | undefined;
          return [k, present(f) ? { value: f!.value, source_url: f!.source_url } : { value: null, note: f?.unverified ? 'not verified' : missing }];
        })),
      };
    }),
    rules: [
      'Cite each fact with its source_url. A field marked "not published" is unknown: say the lab does not publish it; never fill it in.',
      'A field marked "not verified" means the source could not be checked: say Mindy could not verify it and point to the operator. Never say the FFRDC does not publish it.',
      'For an FFRDC, `state` is the administrator\'s location from NSF, which may differ from where the work is done.',
      'M&O contractors buy through their own supplier portals; these purchases do not appear in SAM.gov or FSRS subaward data.',
      ...(hits.length === 0 && query ? [`No lab in this directory matches "${query}". Say so and state the coverage line.`] : []),
    ],
  };
}

/** Rows (and fields) that carry a value without a source — must be empty. Used by the unit test. */
export function unsourcedFields(entries: readonly LabSupplierEntry[] = ALL_ENTRIES): string[] {
  const bad: string[] = [];
  for (const l of entries) {
    for (const k of [...LAB_FIELDS, ...(l.sponsor ? ['sponsor' as const] : [])]) {
      const f = l[k] as Sourced<unknown>;
      const has = f && f.value != null && !(Array.isArray(f.value) && f.value.length === 0);
      if (has && (!f.source_url || !/^https:\/\//.test(f.source_url) || !f.retrieved_on)) bad.push(`${l.id}.${k}`);
    }
  }
  return bad;
}
