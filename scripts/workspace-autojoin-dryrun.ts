/**
 * DRY RUN ONLY: workspace auto-join cleanup preview (HIGH; any data change needs Eric's explicit approval).
 *
 * The old rule joined every user of a non-personal email domain to one workspace keyed by the domain, with no invite.
 * The code fix (src/lib/app/workspace.ts membershipIsUsable) already stops such memberships from sharing anything.
 * This script only COUNTS what a later, separately approved cleanup would move: auto-joined memberships in shared
 * domain workspaces, and the records those members own that are stamped with that workspace.
 *
 * Prints COUNTS ONLY: no emails, no domains, no workspace ids. Read-only. `--go` is refused here by design.
 *   npx tsx scripts/workspace-autojoin-dryrun.ts
 */
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import { membershipUsability } from '../src/lib/app/workspace';

dotenv.config({ path: '.env.local', quiet: true });

if (process.argv.includes('--go')) {
  console.error('Refused: this script is a dry run only. A cleanup that writes data is a separate change that needs Eric\'s explicit approval.');
  process.exit(2);
}

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) { console.error('NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing (vercel env pull .env.local)'); process.exit(1); }
const sb = createClient(url, key, { auth: { persistSession: false } });

type M = { id: string; workspace_id: string; user_email: string; role: string; status: string; invited_by: string | null };

async function allMembers(): Promise<M[]> {
  const out: M[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from('mi_beta_team_members').select('id, workspace_id, user_email, role, status, invited_by').eq('status', 'active').order('id').range(from, from + 999);
    if (error) throw new Error(`members read failed: ${error.message}`);
    out.push(...((data || []) as M[]));
    if (!data || data.length < 1000) break;
  }
  return out;
}

/** null = could not be counted (unknown, never 0). */
async function ownedRows(table: string, email: string, workspaceId: string): Promise<number | null> {
  const { count, error } = await sb.from(table).select('id', { count: 'exact', head: true }).eq('user_email', email).eq('workspace_id', workspaceId);
  return error || typeof count !== 'number' ? null : count;
}

async function main() {
  const members = await allMembers();
  const byWs = new Map<string, M[]>();
  // Every domain-keyed workspace (a legacy "team-example.com" is a domain too; only team-<generated> ids are teams).
  for (const m of members) if (!m.workspace_id.includes('@') && !/^team-[^.@]+$/.test(m.workspace_id)) (byWs.get(m.workspace_id) || byWs.set(m.workspace_id, []).get(m.workspace_id)!).push(m);
  const shared = [...byWs.values()].filter((ms) => ms.length >= 2);
  let unusable = 0; let wsAffected = 0; const moves: Record<string, number> = {}; let unknownCounts = 0; let unknownMembers = 0;
  for (const ms of shared) {
    let hit = false;
    for (const m of ms) {
      const u = await membershipUsability(m, m.user_email, sb);
      if (u === 'usable') continue;
      if (u === 'unknown') { unknownMembers++; continue; } // a failed lookup is never counted as auto-joined
      unusable++; hit = true;
      for (const t of ['user_pipeline', 'user_teaming_partners', 'user_target_list']) {
        const n = await ownedRows(t, m.user_email, m.workspace_id);
        if (n == null) unknownCounts++; else moves[t] = (moves[t] || 0) + n;
      }
    }
    if (hit) wsAffected++;
  }
  console.log('DRY RUN (no writes). Counts only.');
  console.log(`active memberships read: ${members.length}`);
  console.log(`domain workspaces with >= 2 active members: ${shared.length}`);
  console.log(`  of which contain auto-joined (not invited / not team) memberships: ${wsAffected}`);
  console.log(`auto-joined memberships a cleanup would move to the member's own workspace: ${unusable}`);
  for (const [t, n] of Object.entries(moves)) console.log(`  ${t} rows owned by those members, stamped with the shared workspace: ${n}`);
  if (unknownCounts) console.log(`  row counts that could not be read (unknown, not zero): ${unknownCounts}`);
  if (unknownMembers) console.log(`memberships whose status could not be determined (unknown, not counted): ${unknownMembers}`);
}

main().catch((e) => { console.error((e as Error).message); process.exit(1); });
