#!/usr/bin/env python3
"""Build a derived agencies SEO dataset from source JSONs.

Output: src/data/agencies-seo.ts (typed array + helpers).

Source-of-truth list = agency-toptier-codes.json (49 federal agencies).
Joined with budget, pain-points, procurement-sources, spending data,
and verified dollar-figure provenance (agencies-seo-dollar-sources.json).
Run after any of those source files change; never hand-edit the output.
"""
from __future__ import annotations

import argparse
from collections import Counter
import json
import os
import re
import sys
from urllib.parse import urlparse

# Agencies present in the inputs but deliberately NOT emitted into the generated snapshot. They are already served by
# the public overlay (src/lib/seo/public-agency-pages.ts, AGENCY_PAGE_ADDITIONS) with reviewed directory data only, so
# emitting them here would duplicate their pages and publish generated text that has not been reviewed.
SEO_EXCLUDED = {
    'consumer-product-safety-commission': 'served by the public overlay; its generated pain-point/priority text carries unverified dollar figures (fact-check rule)',
    'appalachian-regional-commission': 'served by the public overlay; no budget, pain points or procurement data to generate',
    'election-assistance-commission': 'served by the public overlay; no budget, pain points or procurement data to generate',
}

DOLLAR_RE = re.compile(
    r'[\$\uFF04\uFE69]\s*(?:[\d,]+(?:\.\d+)?|\.\d+)\s*(?:(?:trillion|billion|million|thousand)|[TtBbMmKk])?\+?'
    r'|\b(?:USD|US\$)\s*(?:[\d,]+(?:\.\d+)?|\.\d+)'
    r'|[\$\uFF04\uFE69]\d',
    re.IGNORECASE,
)

ISO_DAY_RE = re.compile(r'^\d{4}-\d{2}-\d{2}$')

# Index-page grouping. Defense covers DoD + DHS + Corps because they
# share buyer behavior. HHS gets its own bucket because it's the
# civilian giant. Cabinet civilians + independents are split per
# standard fed taxonomy.
CABINET_GROUP = {
    'Department of Defense': 'defense',
    'Department of Homeland Security': 'defense',
    'Corps of Engineers - Civil Works': 'defense',
    'Department of Health and Human Services': 'health',
}

CIVILIAN_GROUP = {
    'Department of Education',
    'Department of Veterans Affairs',
    'Department of Energy',
    'Department of Agriculture',
    'Department of the Treasury',
    'Department of Transportation',
    'Department of Justice',
    'Department of the Interior',
    'Department of Labor',
    'Department of Commerce',
    'Department of State',
    'Department of Housing and Urban Development',
}

INDEPENDENT_GROUP = {
    'Environmental Protection Agency',
    'National Aeronautics and Space Administration',
    'General Services Administration',
    'Small Business Administration',
    'Social Security Administration',
    'Nuclear Regulatory Commission',
    'National Science Foundation',
    'Agency for International Development',
    'Office of Personnel Management',
    'Tennessee Valley Authority',
    'Smithsonian Institution',
}


def slugify(s: str) -> str:
    s = s.lower()
    s = re.sub(r'[^\w\s-]', '', s)
    s = re.sub(r'[\s_-]+', '-', s)
    return s.strip('-')


def is_official_source_url(url: str) -> bool:
    if not isinstance(url, str) or not url.strip():
        return False
    parsed = urlparse(url.strip())
    if parsed.scheme != 'https':
        return False
    if parsed.username or parsed.password:
        return False
    host = (parsed.hostname or '').lower()
    return host.endswith('.gov') or host.endswith('.mil')


def find_dollar_tokens(text: str) -> list[str]:
    if not isinstance(text, str) or not text:
        return []
    return [m.group(0).strip() for m in DOLLAR_RE.finditer(text)]


def normalize_token(token: str) -> str:
    return re.sub(r'\s+', ' ', token.strip()).lower()


FUNDING_BASES = {
    "request", "plan", "estimated_obligations", "appropriations",
    "portfolio", "statutory_funding", "threshold", "payments", "awards",
}


def load_dollar_sources(path: str) -> tuple[dict[tuple[str, str, str], dict], set[str]]:
    if not os.path.exists(path):
        sys.exit(f'build-agencies-seo: missing dollar source registry {path}')
    with open(path) as f:
        doc = json.load(f)

    raw_pending = doc.get('pendingBatchSlugs')
    if raw_pending is None:
        raw_pending = []
    if not isinstance(raw_pending, list) or not all(isinstance(s, str) and s.strip() for s in raw_pending):
        sys.exit(f'build-agencies-seo: {path} pendingBatchSlugs must be a list of non-empty strings')
    pending = set(raw_pending)
    excluded_overlap = sorted(pending & set(SEO_EXCLUDED))
    if excluded_overlap:
        sys.exit(f'build-agencies-seo: pendingBatchSlugs contains excluded slugs: {excluded_overlap}')
    entries = doc.get('entries')
    if not isinstance(entries, list):
        sys.exit(f'build-agencies-seo: {path} must contain an "entries" array')

    by_key: dict[tuple[str, str, str], dict] = {}
    errors: list[str] = []

    for idx, entry in enumerate(entries):
        if not isinstance(entry, dict):
            errors.append(f'entries[{idx}]: must be an object')
            continue
        slug = entry.get('slug')
        field = entry.get('field')
        orig = entry.get('originalText')
        verdict = entry.get('verdict')
        emitted = entry.get('emittedText')
        verified_at = entry.get('verifiedAt')

        if not isinstance(slug, str) or not slug:
            errors.append(f'entries[{idx}]: missing slug')
            continue
        if field not in ('painPoints', 'priorities', 'secondarySources.notes', 'tips'):
            errors.append(f'entries[{idx}] ({slug}): invalid field {field!r}')
            continue
        if not isinstance(orig, str) or not orig.strip():
            errors.append(f'entries[{idx}] ({slug}): missing originalText')
            continue
        if verdict not in ('verified', 'corrected', 'removed'):
            errors.append(f'entries[{idx}] ({slug}): invalid verdict {verdict!r}')
            continue
        if not isinstance(verified_at, str) or not ISO_DAY_RE.match(verified_at):
            errors.append(f'entries[{idx}] ({slug}): verifiedAt must be YYYY-MM-DD, got {verified_at!r}')
            continue

        key = (slug, field, orig.strip())
        if key in by_key:
            errors.append(f'entries[{idx}] ({slug}): duplicate key for {field}: {orig[:60]!r}')
            continue

        if verdict == 'removed':
            if emitted is not None and not isinstance(emitted, str):
                errors.append(f'entries[{idx}] ({slug}): removed emittedText must be string or null')
                continue
            if isinstance(emitted, str) and find_dollar_tokens(emitted):
                errors.append(
                    f'entries[{idx}] ({slug}): removed entry still contains $ in emittedText: {emitted!r}'
                )
                continue
            if not isinstance(entry.get('reason'), str) or not entry['reason'].strip():
                errors.append(f'entries[{idx}] ({slug}): removed entry must record a non-empty reason')
                continue
        else:
            if not isinstance(emitted, str) or not emitted.strip():
                errors.append(f'entries[{idx}] ({slug}): {verdict} entry must have non-empty emittedText')
                continue
            tokens = find_dollar_tokens(emitted)
            if tokens:
                source_name = entry.get('sourceName')
                source_url = entry.get('sourceUrl')
                basis = entry.get('fiscalYearOrBasis')
                funding_basis = entry.get('fundingBasis')
                if not isinstance(funding_basis, str) or funding_basis not in FUNDING_BASES:
                    errors.append(f'entries[{idx}] ({slug}): invalid fundingBasis {funding_basis!r}')
                verified_amounts = entry.get('verifiedAmounts')
                if not isinstance(source_name, str) or not source_name.strip():
                    errors.append(f'entries[{idx}] ({slug}): missing sourceName')
                if not is_official_source_url(source_url):
                    errors.append(
                        f'entries[{idx}] ({slug}): sourceUrl must be https .gov/.mil, got {source_url!r}'
                    )
                if not isinstance(basis, str) or not basis.strip():
                    errors.append(f'entries[{idx}] ({slug}): missing fiscalYearOrBasis')
                if not isinstance(verified_amounts, list) or not verified_amounts:
                    errors.append(f'entries[{idx}] ({slug}): missing verifiedAmounts for {tokens}')
                else:
                    recorded = {normalize_token(a) for a in verified_amounts if isinstance(a, str)}
                    missing_tokens = [t for t in tokens if normalize_token(t) not in recorded]
                    if missing_tokens:
                        errors.append(
                            f'entries[{idx}] ({slug}): emittedText contains unrecorded $ tokens {missing_tokens}'
                        )

        by_key[key] = entry

    audited_slugs = {slug for (slug, _, _) in by_key}
    overlap = sorted(pending & audited_slugs)
    if overlap:
        errors.append(f'pendingBatchSlugs overlaps with audited entries: {overlap}')

    if errors:
        msg = 'build-agencies-seo: invalid dollar source registry:\n  - ' + '\n  - '.join(errors)
        sys.exit(msg)

    return by_key, pending


def iter_record_strings(rec: dict):
    """Yield (field_path, text) for every emitted string in an AgencySeo record."""
    for field in ('name', 'abbreviation'):
        val = rec.get(field)
        if isinstance(val, str):
            yield field, val
    for i, item in enumerate(rec.get('painPoints') or []):
        if isinstance(item, str):
            yield f'painPoints[{i}]', item
    for i, item in enumerate(rec.get('priorities') or []):
        if isinstance(item, str):
            yield f'priorities[{i}]', item
    proc = rec.get('procurement') or {}
    if isinstance(proc.get('tips'), str):
        yield 'procurement.tips', proc['tips']
    for i, s in enumerate(proc.get('primarySources') or []):
        if isinstance(s, str):
            yield f'procurement.primarySources[{i}]', s
    for i, s in enumerate(proc.get('secondarySources') or []):
        if isinstance(s, dict):
            for k in ('name', 'type', 'notes'):
                if isinstance(s.get(k), str):
                    yield f'procurement.secondarySources[{i}].{k}', s[k]
    for i, v in enumerate(proc.get('topVehicles') or []):
        if isinstance(v, dict):
            for k, val in v.items():
                if isinstance(val, str):
                    yield f'procurement.topVehicles[{i}].{k}', val
    patterns = proc.get('spendingPatterns')
    if isinstance(patterns, dict):
        for k, val in patterns.items():
            if isinstance(val, str):
                yield f'procurement.spendingPatterns.{k}', val


def validate_records_no_unsourced_dollars(
    records: list[dict],
    budget_doc: dict,
    pending_slugs: set[str],
    strict: bool,
) -> None:
    """Fail the build if ANY emitted $ figure lacks a verified official source."""
    violations: list[str] = []

    has_budget_numbers = any(
        r.get('fy26BudgetB') is not None or r.get('fy25BudgetB') is not None for r in records
    )
    if has_budget_numbers:
        b_source = budget_doc.get('source')
        b_url = budget_doc.get('sourceUrl')
        if not isinstance(b_source, str) or not b_source.strip():
            violations.append('agency-budget-data.json: missing top-level "source" for fy26BudgetB/fy25BudgetB')
        if not is_official_source_url(b_url):
            violations.append(
                f'agency-budget-data.json: top-level "sourceUrl" must be https .gov/.mil, got {b_url!r}'
            )

    for rec in records:
        slug = rec['slug']
        if not strict and slug in pending_slugs:
            continue
        sources_map = rec.get('dollarSources') or {}
        for field_path, text in iter_record_strings(rec):
            tokens = find_dollar_tokens(text)
            if not tokens:
                continue
            cite = sources_map.get(text)
            if not isinstance(cite, dict):
                violations.append(
                    f'{slug} | {field_path} | unsourced {tokens} in: {text!r}'
                )
                continue
            if not cite.get('sourceName') or not cite.get('fiscalYearOrBasis') or not is_official_source_url(cite.get('sourceUrl')):
                violations.append(
                    f'{slug} | {field_path} | incomplete citation for {tokens}: {cite!r}'
                )

    if violations:
        print('ERROR: build-agencies-seo refused to emit unsourced dollar figures:', file=sys.stderr)
        for v in violations:
            print(f'  - {v}', file=sys.stderr)
        sys.exit(1)


def build(base_dir: str, out_path: str, check_only: bool, strict: bool) -> None:
    with open(f'{base_dir}/agency-toptier-codes.json') as f:
        toptier = json.load(f)
    with open(f'{base_dir}/agency-budget-data.json') as f:
        budget_doc = json.load(f)
        budget = budget_doc['agencies']
    with open(f'{base_dir}/agency-pain-points.json') as f:
        pain = json.load(f)['agencies']
    with open(f'{base_dir}/agency-procurement-sources.json') as f:
        proc = json.load(f)['agencies']
    with open(f'{base_dir}/agency-spending-complete.json') as f:
        spending_all = json.load(f)['agencies']

    sources_path = f'{base_dir}/agencies-seo-dollar-sources.json'
    dollar_entries, pending_slugs = load_dollar_sources(sources_path)
    matched_entry_keys: set[tuple[str, str, str]] = set()

    def find_pain(name):
        if name in pain:
            return name
        short = name.replace('Department of ', '').strip()
        if short in pain:
            return short
        for k in pain:
            if k.lower() == name.lower():
                return k
        return None

    def find_proc(name):
        if name in proc:
            return name
        if name.upper() in proc:
            return name.upper()
        aliases = {
            'Department of the Treasury': 'DEPARTMENT OF TREASURY',
        }
        if name in aliases and aliases[name] in proc:
            return aliases[name]
        return None

    def resolve_text(slug: str, field: str, text: str, dollar_sources: dict) -> str | None:
        cleaned = text.strip()
        key = (slug, field, cleaned)
        entry = dollar_entries.get(key)
        if entry is None:
            return cleaned
        matched_entry_keys.add(key)
        verdict = entry['verdict']
        emitted = entry.get('emittedText')
        if verdict == 'removed':
            return emitted.strip() if isinstance(emitted, str) and emitted.strip() else None
        emitted_clean = emitted.strip()
        if find_dollar_tokens(emitted_clean):
            dollar_sources[emitted_clean] = {
                'sourceName': entry['sourceName'].strip(),
                'sourceUrl': entry['sourceUrl'].strip(),
                'fiscalYearOrBasis': entry['fiscalYearOrBasis'].strip(),
                'fundingBasis': entry['fundingBasis'],
                'verifiedAt': entry['verifiedAt'].strip(),
            }
        return emitted_clean

    records = []
    for name, info in toptier.items():
        slug = slugify(name)
        if slug in SEO_EXCLUDED:
            continue

        pp_key = find_pain(name)
        pr_key = find_proc(name)
        spend_key = name if name in spending_all else None

        budget_data = budget.get(name)
        fy26_budget_b = None
        fy25_budget_b = None
        trend = None
        pct_change = None
        if budget_data:
            fy26 = budget_data.get('fy2026', {}).get('budgetAuthority', 0)
            fy25 = budget_data.get('fy2025', {}).get('budgetAuthority', 0)
            if fy26:
                fy26_budget_b = round(fy26 / 1e9, 1)
            if fy25:
                fy25_budget_b = round(fy25 / 1e9, 1)
            trend = budget_data.get('change', {}).get('trend')
            pct_change = budget_data.get('change', {}).get('percent')

        pain_obj = pain.get(pp_key, {}) if pp_key else {}
        proc_obj = proc.get(pr_key, {}) if pr_key else {}
        spend_obj = spending_all.get(spend_key, {}) if spend_key else {}

        if name in CABINET_GROUP:
            group = CABINET_GROUP[name]
        elif name in CIVILIAN_GROUP:
            group = 'civilian'
        elif name in INDEPENDENT_GROUP:
            group = 'independent'
        else:
            group = 'small'

        dollar_sources: dict[str, dict] = {}

        # Filter pain points: drop generic GAO citations, cap at 6 before fact-check resolution.
        raw_pains = pain_obj.get('painPoints', []) or []
        candidate_pains = []
        for p in raw_pains:
            if not isinstance(p, str):
                continue
            if '(Source: GAO)' in p:
                continue
            candidate_pains.append(p.strip())
            if len(candidate_pains) >= 6:
                break
        cleaned_pains = []
        for p in candidate_pains:
            resolved = resolve_text(slug, 'painPoints', p, dollar_sources)
            if resolved is not None:
                cleaned_pains.append(resolved)

        raw_prio = pain_obj.get('priorities', []) or []
        candidate_prio = []
        for p in raw_prio:
            if isinstance(p, str):
                candidate_prio.append(p.strip())
            elif isinstance(p, dict):
                v = p.get('title') or p.get('name')
                if v:
                    candidate_prio.append(v.strip())
            if len(candidate_prio) >= 5:
                break
        cleaned_prio = []
        for p in candidate_prio:
            resolved = resolve_text(slug, 'priorities', p, dollar_sources)
            if resolved is not None:
                cleaned_prio.append(resolved)

        # Procurement secondary sources cleanup
        sec_sources = proc_obj.get('secondarySources', []) if pr_key else []
        cleaned_sec = []
        for s in sec_sources:
            if not isinstance(s, dict):
                continue
            raw_notes = s.get('notes', '')
            resolved_notes = (
                resolve_text(slug, 'secondarySources.notes', raw_notes, dollar_sources)
                if isinstance(raw_notes, str) and raw_notes.strip()
                else ''
            )
            entry = {
                'name': s.get('name', ''),
                'url': s.get('url', ''),
                'type': s.get('type', ''),
                'notes': resolved_notes or '',
            }
            # What the entry records about itself drives how the page presents it (src/lib/seo/agency-portals.ts).
            # listsOpps: true/false recorded; missing or null = not recorded (shown as unverified). Anything else is a data
            # error and fails the build, never a claim.
            if s.get('listsOpps') is not None:
                if not isinstance(s['listsOpps'], bool):
                    sys.exit(f"build-agencies-seo: {s.get('name')!r} has a non-boolean listsOpps ({s['listsOpps']!r})")
                entry['listsOpps'] = s['listsOpps']
            if s.get('access'):
                entry['access'] = s['access']
            cleaned_sec.append(entry)

        raw_tips = proc_obj.get('tips', '') if pr_key else ''
        resolved_tips = (
            resolve_text(slug, 'tips', raw_tips, dollar_sources)
            if isinstance(raw_tips, str) and raw_tips.strip()
            else ''
        )

        rec = {
            'slug': slug,
            'name': name,
            'abbreviation': info.get('abbreviation', ''),
            'cgac': info.get('code', ''),
            'group': group,
            'fy26BudgetB': fy26_budget_b,
            'fy25BudgetB': fy25_budget_b,
            'budgetTrend': trend,
            'budgetChangePct': pct_change,
            'painPoints': cleaned_pains,
            'priorities': cleaned_prio,
            'procurement': {
                'primarySources': proc_obj.get('primarySources', []) if pr_key else [],
                'secondarySources': cleaned_sec,
                'spendingPatterns': proc_obj.get('spendingPatterns', {}) if pr_key else {},
                'topVehicles': (proc_obj.get('topVehicles', []) if pr_key else (spend_obj.get('topVehicles', []) if spend_obj else [])),
                'tips': resolved_tips or '',
            },
        }
        if dollar_sources:
            rec['dollarSources'] = dollar_sources
        records.append(rec)

    # Sort by FY26 budget desc; ties broken alphabetically
    records.sort(key=lambda r: (-(r['fy26BudgetB'] or 0), r['name']))

    # Fail if any entry in agencies-seo-dollar-sources.json did not match any source string
    unmatched = [k for k in dollar_entries if k not in matched_entry_keys]
    if unmatched:
        print('ERROR: build-agencies-seo found unmatched entries in agencies-seo-dollar-sources.json:', file=sys.stderr)
        for slug, field, orig in unmatched:
            print(f'  - {slug} | {field} | {orig!r}', file=sys.stderr)
        sys.exit(1)

    validate_records_no_unsourced_dollars(records, budget_doc, pending_slugs, strict=strict)

    ts_header = '''/**
 * agencies-seo.ts — Derived dataset for /agencies/* SEO pages.
 *
 * Built from:
 *   - agency-toptier-codes.json   (49 federal agency canonical list)
 *   - agency-budget-data.json     (FY25/FY26 budget authority)
 *   - agency-pain-points.json     (per-agency pain points + priorities)
 *   - agency-procurement-sources.json (where they post opportunities)
 *   - agency-spending-complete.json (contract vehicles + spend patterns)
 *   - agencies-seo-dollar-sources.json (verified sources & dispositions for prose $ figures)
 *
 * Regenerate via `python3 scripts/build-agencies-seo.py` if source
 * data changes. Do not hand-edit — that will get clobbered on the
 * next regeneration.
 */

export interface DollarSource {
  sourceName: string;
  sourceUrl: string;
  fiscalYearOrBasis: string;
  fundingBasis: 'request' | 'plan' | 'estimated_obligations' | 'appropriations' | 'portfolio' | 'statutory_funding' | 'threshold' | 'payments' | 'awards';
  verifiedAt: string;
}

export interface AgencyProcurement {
  primarySources: string[];
  secondarySources: Array<{
    name: string;
    url: string;
    type: string;
    notes: string;
    /** Whether the portal lists opportunities itself (absent = not recorded). */
    listsOpps?: boolean;
    /** How it is reached: public / view-register-to-bid / registration / sam-routed (absent = not recorded). */
    access?: string;
  }>;
  spendingPatterns: Record<string, number>;
  topVehicles: Array<{
    name: string;
    manager?: string;
    naics?: string[];
  }>;
  tips: string;
}

export interface AgencySeo {
  slug: string;
  name: string;
  abbreviation: string;
  cgac: string;
  /** index-page grouping: defense | health | civilian | independent | small */
  group: 'defense' | 'health' | 'civilian' | 'independent' | 'small';
  /** FY26 budget authority in $B. null when no source data. */
  fy26BudgetB: number | null;
  fy25BudgetB: number | null;
  budgetTrend: string | null;
  budgetChangePct: number | null;
  painPoints: string[];
  priorities: string[];
  procurement: AgencyProcurement;
  /** Verified official source metadata keyed by exact emitted text for every prose $ figure. */
  dollarSources?: Record<string, DollarSource>;
}

'''

    ts_data = 'export const AGENCIES_SEO: AgencySeo[] = ' + json.dumps(records, indent=2) + ';\n\n'

    ts_helpers = '''export const AGENCIES_BY_SLUG: Record<string, AgencySeo> = Object.fromEntries(
  AGENCIES_SEO.map((a) => [a.slug, a]),
);

export function getAgencyBySlug(slug: string): AgencySeo | undefined {
  return AGENCIES_BY_SLUG[slug];
}

export function getAgenciesByGroup(group: AgencySeo['group']): AgencySeo[] {
  return AGENCIES_SEO.filter((a) => a.group === group);
}

/**
 * Related agencies = same group, excluding the focal agency, top 4 by
 * budget. Falls back to top-budget overall when the group is sparse.
 */
export function getRelatedAgencies(agency: AgencySeo, limit = 4): AgencySeo[] {
  const sameGroup = AGENCIES_SEO.filter(
    (a) => a.group === agency.group && a.slug !== agency.slug,
  );
  if (sameGroup.length >= limit) return sameGroup.slice(0, limit);
  const filler = AGENCIES_SEO.filter(
    (a) => a.slug !== agency.slug && !sameGroup.includes(a),
  ).slice(0, limit - sameGroup.length);
  return [...sameGroup, ...filler];
}
'''

    generated = ts_header + ts_data + ts_helpers
    if check_only:
        with open(out_path) as f:
            committed = f.read()
        if committed != generated:
            print(f'DRIFT: {out_path} differs from the generator output. Run: python3 scripts/build-agencies-seo.py', file=sys.stderr)
            sys.exit(1)
        print(f'OK: {out_path} matches the generator output ({len(records)} records)')
        sys.exit(0)

    with open(out_path, 'w') as f:
        f.write(generated)

    print(f'Wrote {out_path}')
    print(f'Total records: {len(records)}')

    groups = Counter(r['group'] for r in records)
    print('Group counts:')
    for g, c in sorted(groups.items()):
        print(f'  {g}: {c}')
    print(f'Budget coverage: {sum(1 for r in records if r["fy26BudgetB"])}/{len(records)}')
    print(f'Pain-points coverage: {sum(1 for r in records if r["painPoints"])}/{len(records)}')
    print(f'Procurement coverage: {sum(1 for r in records if r["procurement"]["primarySources"])}/{len(records)}')


def main() -> None:
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    default_base = os.path.join(root, 'src', 'data')

    parser = argparse.ArgumentParser(description='Build src/data/agencies-seo.ts from source JSONs.')
    parser.add_argument('--check', action='store_true', help='Verify committed output matches generator without writing.')
    parser.add_argument('--strict', action='store_true', help='Fail on unsourced $ across ALL agencies (ignore pendingBatchSlugs).')
    parser.add_argument('--base-dir', default=default_base, help='Directory containing agency-*.json inputs.')
    parser.add_argument('--output', default=None, help='Output .ts file path (defaults to <base-dir>/agencies-seo.ts).')
    args = parser.parse_args()

    out_path = args.output or os.path.join(args.base_dir, 'agencies-seo.ts')
    build(args.base_dir, out_path, check_only=args.check, strict=args.strict)


if __name__ == '__main__':
    main()
