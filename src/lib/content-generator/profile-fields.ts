/**
 * The Content Reaper profile API identifies callers by email alone (KV-only logins), so it may only touch the
 * business-profile fields its page edits. Access, trial, billing and identity columns are never written or returned.
 */
const WRITABLE = [
  'company_name', 'role_title', 'phone_number', 'website', 'naics_codes', 'business_type', 'core_services',
  'differentiators', 'certifications', 'contract_vehicles', 'brand_colors', 'target_agencies', 'welcome_modal_seen',
] as const;
const READABLE = [...WRITABLE, 'user_id', 'email', 'tier', 'preferences'] as const;

function pick(source: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(keys.filter((k) => k in source).map((k) => [k, source[k]]));
}

export function pickWritableProfile(body: Record<string, unknown>): Record<string, unknown> {
  return pick(body, WRITABLE);
}

export function pickReadableProfile(row: Record<string, unknown> | null): Record<string, unknown> | null {
  return row ? pick(row, READABLE) : null;
}
