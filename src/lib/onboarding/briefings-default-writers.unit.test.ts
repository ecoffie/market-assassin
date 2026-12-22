/**
 * SEC-5b (2026-10-03): user_notification_settings.briefings_enabled defaults to FALSE
 * (20261003_briefings_enabled_default_false.sql). That is only safe because every PAID
 * provisioning path writes TRUE explicitly; a paid path that relied on the old TRUE default
 * would leave a paying customer entitled but never sent a briefing (the watch-key-accounts
 * drift class: 27 accounts, 14 paying, 2026-08-05). This pins each paid writer.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '..', '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

describe('paid provisioning never relies on the briefings_enabled column default', () => {
  it.each([
    ['src/lib/onboarding/ensure-notification-settings.ts', 'new paying customer row'],
    ['src/lib/access-codes.ts', 'grantBriefingAccess seed row'],
    ['src/lib/alerts/paused-delivery.ts', 'paid-state refresh of an existing row'],
    ['src/lib/supabase/briefings-entitlement.ts', 'entitlement → delivery sync'],
    ['scripts/grant-mindy-pro-once.ts', 'manual Pro / advocate grant'],
  ])('%s (%s) writes briefings_enabled true explicitly', (file) => {
    expect(read(file)).toMatch(/briefings_enabled\s*[:=]\s*true/);
  });

  it('grantBriefingAccess seeds the flag inside its own upsert', () => {
    const src = read('src/lib/access-codes.ts');
    const fn = src.slice(src.indexOf('export async function grantBriefingAccess'));
    const upsert = fn.slice(fn.indexOf('.upsert('), fn.indexOf("onConflict: 'user_email'"));
    expect(upsert).toMatch(/briefings_enabled:\s*true/);
  });

  it('the FHC membership upsert in the Stripe webhook writes the flag (FHC grants access_briefings)', () => {
    const src = read('src/app/api/stripe-webhook/route.ts');
    const fhc = src.slice(src.indexOf('// Set alert frequency to daily for FHC members'));
    const upsert = fhc.slice(fhc.indexOf('.upsert('), fhc.indexOf("onConflict: 'user_email'"));
    expect(upsert).toMatch(/briefings_enabled:\s*true/);
  });

  it('the workspace-member targeting seed never writes the flag (membership is not a briefings entitlement)', () => {
    // The seed moved out of the route (#3588); the route must still delegate to it.
    expect(read('src/app/api/app/workspace/route.ts')).toMatch(/seedMemberWorkspaceDefaults\(sb, memberEmail, defaults\)/);
    const src = read('src/lib/profile/workspace-member-seed.ts');
    expect(src).not.toMatch(/briefings_enabled\s*:/);
    expect(src).toMatch(/briefings_enabled deliberately omitted \(SEC-5b\)/);
  });

  it('applyMemberGrant (Pro/Team grants, $99 Pro Member plan) turns delivery on for every grant', () => {
    const src = read('src/lib/admin/member-grants.ts');
    expect(src).toMatch(/import \{ enableBriefingsDelivery \} from '@\/lib\/supabase\/briefings-entitlement'/);
    const fn = src.slice(src.indexOf('export async function applyMemberGrant'));
    const body = fn.slice(0, fn.indexOf('// 4) Welcome email'));
    expect(body).toMatch(/if \(granting\) \{\s*try \{\s*const res = await enableBriefingsDelivery\(supabase, email\)/);
  });

  it('ships a rollback that restores the old default', () => {
    const sql = read('supabase/rollbacks/20261003_briefings_enabled_default_false.down.sql')
      .split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
    expect(sql).toMatch(/ALTER COLUMN briefings_enabled SET DEFAULT true/);
    expect(sql).not.toMatch(/\bUPDATE\b/i);
  });

  it('the rollback removes only its own schema_migrations row, guarded, inside one transaction', () => {
    const sql = read('supabase/rollbacks/20261003_briefings_enabled_default_false.down.sql')
      .split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
    expect(sql).toMatch(/^\s*BEGIN;/m);
    expect(sql).toMatch(/COMMIT;\s*$/);
    expect(sql).toMatch(/IF to_regclass\('public\.schema_migrations'\) IS NOT NULL THEN\s*DELETE FROM public\.schema_migrations WHERE version = '20261003_briefings_enabled_default_false\.sql';/);
    expect(sql.match(/DELETE FROM/g)).toHaveLength(1);
    expect(sql.indexOf('SET DEFAULT true')).toBeLessThan(sql.indexOf('DELETE FROM'));
  });

  it('the migration only changes the default, never existing rows', () => {
    const sql = read('supabase/migrations/20261003_briefings_enabled_default_false.sql')
      .split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
    expect(sql).toMatch(/ALTER COLUMN briefings_enabled SET DEFAULT false/);
    expect(sql).not.toMatch(/\bUPDATE\b/i);
  });

  it('the free-row helper stays explicit false', () => {
    expect(read('src/lib/onboarding/free-notification-defaults.ts')).toMatch(/briefings_enabled:\s*false/);
  });
});
