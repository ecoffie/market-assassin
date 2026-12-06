import { createClient } from '@supabase/supabase-js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _supabase: any = null;
export function getAppSupabase() {
  if (!_supabase) {
    _supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );
  }
  return _supabase;
}

export function normalizeEmail(email: string) {
  return email.toLowerCase().trim();
}

export function getWorkspaceId(email: string) {
  const normalized = normalizeEmail(email);
  const domain = normalized.split('@')[1] || normalized;
  const personalDomains = new Set(['gmail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'icloud.com', 'aol.com']);
  return personalDomains.has(domain) ? normalized : domain;
}

export async function ensureAppWorkspaceSchema() {
  const supabase = getAppSupabase();
  const { error } = await supabase.from('mi_beta_team_members').select('id').limit(1);
  if (!error || error.code !== '42P01') return { ready: true };

  const { error: migrationError } = await supabase.rpc('exec_migration', {
    sql_query: `
      CREATE TABLE IF NOT EXISTS mi_beta_team_members (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        workspace_id TEXT NOT NULL,
        user_email TEXT NOT NULL,
        invited_email TEXT,
        role TEXT NOT NULL DEFAULT 'member',
        status TEXT NOT NULL DEFAULT 'active',
        invited_by TEXT,
        invited_at TIMESTAMPTZ DEFAULT NOW(),
        accepted_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        CONSTRAINT unique_mi_beta_team_member UNIQUE (workspace_id, user_email)
      );

      CREATE TABLE IF NOT EXISTS mi_beta_user_settings (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        workspace_id TEXT NOT NULL,
        user_email TEXT NOT NULL,
        company_name TEXT,
        display_name TEXT,
        role_title TEXT,
        -- naics_codes RETIRED (migration 20260629): targeting lives in
        -- user_notification_settings. Omitted here so this CREATE never re-adds it.
        target_agencies TEXT[],
        email_frequency TEXT DEFAULT 'daily',
        onboarding_completed BOOLEAN DEFAULT false,
        two_factor_required BOOLEAN DEFAULT true,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        CONSTRAINT unique_mi_beta_user_settings UNIQUE (user_email)
      );

      CREATE TABLE IF NOT EXISTS mi_beta_workspace_settings (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        workspace_id TEXT NOT NULL,
        company_name TEXT,
        default_naics_codes TEXT[],
        default_agencies TEXT[],
        updated_by TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        CONSTRAINT unique_mi_beta_workspace_settings UNIQUE (workspace_id)
      );

      CREATE TABLE IF NOT EXISTS mi_beta_activity (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        workspace_id TEXT NOT NULL,
        user_email TEXT NOT NULL,
        actor_email TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT,
        action TEXT NOT NULL,
        summary TEXT NOT NULL,
        metadata JSONB DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS mi_beta_market_focuses (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        workspace_id TEXT NOT NULL,
        user_email TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT,
        filters JSONB NOT NULL DEFAULT '{}'::jsonb,
        is_default BOOLEAN NOT NULL DEFAULT false,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      ALTER TABLE user_pipeline ADD COLUMN IF NOT EXISTS workspace_id TEXT;
      ALTER TABLE user_pipeline ADD COLUMN IF NOT EXISTS owner_email TEXT;
      ALTER TABLE user_pipeline ADD COLUMN IF NOT EXISTS created_by TEXT;
      ALTER TABLE user_pipeline ADD COLUMN IF NOT EXISTS updated_by TEXT;
      ALTER TABLE user_teaming_partners ADD COLUMN IF NOT EXISTS workspace_id TEXT;
      ALTER TABLE user_teaming_partners ADD COLUMN IF NOT EXISTS owner_email TEXT;
      ALTER TABLE user_teaming_partners ADD COLUMN IF NOT EXISTS created_by TEXT;
      ALTER TABLE user_teaming_partners ADD COLUMN IF NOT EXISTS updated_by TEXT;

      CREATE TABLE IF NOT EXISTS mi_beta_comments (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        workspace_id TEXT NOT NULL,
        pipeline_id UUID REFERENCES user_pipeline(id) ON DELETE CASCADE,
        user_email TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_mi_beta_team_workspace ON mi_beta_team_members(workspace_id);
      CREATE INDEX IF NOT EXISTS idx_mi_beta_settings_workspace ON mi_beta_user_settings(workspace_id);
      CREATE INDEX IF NOT EXISTS idx_mi_beta_activity_workspace ON mi_beta_activity(workspace_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_mi_beta_market_focuses_workspace ON mi_beta_market_focuses(workspace_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_mi_beta_market_focuses_user ON mi_beta_market_focuses(user_email, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_pipeline_workspace ON user_pipeline(workspace_id);
      CREATE INDEX IF NOT EXISTS idx_teaming_workspace ON user_teaming_partners(workspace_id);
      CREATE INDEX IF NOT EXISTS idx_mi_beta_comments_pipeline ON mi_beta_comments(pipeline_id, created_at DESC);
    `,
  });

  return { ready: !migrationError, error: migrationError?.message };
}

type MembershipRow = {
  workspace_id: string;
  status: string;
  role: string;
  id: string;
  invited_by?: string | null;
};

/**
 * The workspace a NEW user starts in: always their own (keyed by the bare email). A domain is never joined
 * automatically: a shared workspace is joined only through an invite or explicit team provisioning (fail closed).
 */
export function personalWorkspaceIdFor(email: string): string {
  return normalizeEmail(email);
}

/**
 * Can this existing membership be used to SHARE a workspace with other people?
 * - explicit: an invite (invited_by), a provisioned team workspace (team-<id>), or an owner/admin whose workspace is a
 *   real team (Team access, or the workspace has invited members);
 * - solo: nobody else is an active member, so nothing is shared either way (keeps a solo company user's own records);
 * - otherwise it was auto-joined by email domain: NOT usable (the caller gets their personal workspace instead).
 */
export type MembershipUsability = 'usable' | 'not_usable' | 'unknown';

/** Three-way answer (a failed lookup is 'unknown', never a guess). See membershipIsUsable. */
export async function membershipUsability(
  m: MembershipRow,
  email: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any = getAppSupabase(),
): Promise<MembershipUsability> {
  const normalized = normalizeEmail(email);
  if (m.workspace_id === normalized) return 'usable'; // the user's own workspace
  if (m.invited_by) return 'usable';
  // A provisioned team id is `team-<generated>`, never a domain (a legacy "team-example.com" is a domain).
  if (/^team-[^.@]+$/.test(m.workspace_id)) return 'usable';
  // The old auto-join only ever used the member's OWN email domain, so a member from ANOTHER domain can only have been
  // invited or provisioned, even where an older flow left invited_by empty.
  const domainOf = (e: string) => e.split('@')[1] || '';
  if (!m.workspace_id.includes('@') && domainOf(normalized) !== m.workspace_id) return 'usable';
  const { data: others, error: othersErr } = await supabase
    .from('mi_beta_team_members')
    .select('user_email, status, invited_by')
    .eq('workspace_id', m.workspace_id)
    .neq('user_email', normalized);
  if (othersErr) return 'unknown';
  const rows = (others || []) as Array<{ user_email: string; status: string; invited_by?: string | null }>;
  // The old auto-join made the FIRST domain user 'owner', so the role proves nothing. An owner/admin shares only a team
  // THEY built: someone they invited (invited_by = this user). A Team purchase alone never makes a workspace other people
  // auto-joined into a shared one.
  if (['owner', 'admin'].includes(m.role) && rows.some((r) => normalizeEmail(String(r.invited_by || '')) === normalized)) return 'usable';
  return rows.some((r) => r.status === 'active') ? 'not_usable' : 'usable'; // solo: nothing to share
}

/**
 * Can this existing membership be used to SHARE a workspace with other people? Explicit (invite / provisioned team /
 * cross-domain member / owner of an invited team) or solo; an email-domain auto-join into a workspace other people
 * also auto-joined is not. Unknown fails closed.
 */
export async function membershipIsUsable(
  m: MembershipRow,
  email: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any = getAppSupabase(),
): Promise<boolean> {
  return (await membershipUsability(m, email, supabase)) === 'usable';
}

/** A membership lookup failed: who may see a row is UNKNOWN (never "nobody", never a confident 0). */
export class WorkspaceAccessUnknownError extends Error {
  constructor(message = 'Workspace membership could not be checked right now.') { super(message); this.name = 'WorkspaceAccessUnknownError'; }
}

/** Three-way: may `email` share `workspaceId`? A failed lookup is 'unknown'. */
export async function memberUsabilityOf(
  email: string,
  workspaceId: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any = getAppSupabase(),
): Promise<MembershipUsability> {
  const normalized = normalizeEmail(email);
  if (workspaceId === normalized) return 'usable';
  const { data, error } = await supabase
    .from('mi_beta_team_members')
    .select('*')
    .eq('workspace_id', workspaceId)
    .eq('user_email', normalized)
    .eq('status', 'active')
    .maybeSingle();
  if (error) return 'unknown';
  return data ? membershipUsability(data as MembershipRow, normalized, supabase) : 'not_usable';
}

/** Is `email` a member of `workspaceId` whose membership may share it? Unknown fails closed (false). */
export async function isUsableMemberOf(
  email: string,
  workspaceId: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any = getAppSupabase(),
): Promise<boolean> {
  return (await memberUsabilityOf(email, workspaceId, supabase)) === 'usable';
}

/**
 * Rows read by workspace id, narrowed to those this caller may see: their own, or rows whose author is a member who may
 * share the workspace (never a record an email-domain auto-joined user left there). In an authorized coach's client
 * context every row of the client workspace is the client's. One lookup per distinct author.
 */
export async function rowsVisibleToCaller<T extends { user_email?: string | null }>(
  rows: T[],
  callerEmail: string,
  workspaceId: string,
  opts: { asClient?: boolean; alsoAllow?: Array<string | null | undefined> } = {},
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any = getAppSupabase(),
): Promise<T[]> {
  if (opts.asClient) return rows;
  const me = normalizeEmail(callerEmail);
  const allowed = new Set([me, ...(opts.alsoAllow || []).filter(Boolean).map((e) => normalizeEmail(String(e)))]);
  const verdict = new Map<string, MembershipUsability>();
  const out: T[] = [];
  for (const r of rows) {
    const author = normalizeEmail(String(r.user_email || ''));
    if (allowed.has(author)) { out.push(r); continue; }
    if (!author) continue;
    if (!verdict.has(author)) verdict.set(author, await memberUsabilityOf(author, workspaceId, supabase));
    const v = verdict.get(author);
    // A failed lookup is UNKNOWN: throw rather than silently hide rows (a list would read as fewer, a count as 0).
    if (v === 'unknown') throw new WorkspaceAccessUnknownError();
    if (v === 'usable') out.push(r);
  }
  return out;
}

/**
 * Write guard: may this caller change or delete one row read by workspace id? Their own row, or a row whose author may
 * share the workspace (an authorized coach's client context: any row of that client). Same rule as rowsVisibleToCaller.
 */
export async function canCallerTouchRow(
  table: string,
  id: string,
  callerEmail: string,
  workspaceId: string,
  opts: { asClient?: boolean; authorColumn?: string } = {},
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any = getAppSupabase(),
): Promise<boolean> {
  const col = opts.authorColumn || 'user_email';
  const { data, error } = await supabase.from(table).select(`id, workspace_id, ${col}`).eq('id', id).maybeSingle();
  if (error) throw new WorkspaceAccessUnknownError(); // unknown: the route answers 503, never "not found"
  if (!data) return false;
  const me = normalizeEmail(callerEmail);
  const author = normalizeEmail(String((data as Record<string, unknown>)[col] || ''));
  if (author === me) return true;
  if ((data as { workspace_id?: string | null }).workspace_id !== workspaceId) return false;
  if (opts.asClient) return true;
  if (!author) return false;
  const v = await memberUsabilityOf(author, workspaceId, supabase);
  if (v === 'unknown') throw new WorkspaceAccessUnknownError();
  return v === 'usable';
}

/** Is this a Coach Mode CLIENT workspace (org_clients)? A failed lookup is unknown (throws). */
export async function isClientWorkspace(
  workspaceId: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any = getAppSupabase(),
): Promise<boolean> {
  const { data, error } = await supabase.from('org_clients').select('workspace_id').eq('workspace_id', workspaceId).limit(1);
  if (error) throw new WorkspaceAccessUnknownError();
  return Array.isArray(data) && data.length > 0;
}

export async function ensureWorkspaceMember(email: string) {
  const normalized = normalizeEmail(email);
  const personalWorkspaceId = personalWorkspaceIdFor(normalized);
  await ensureAppWorkspaceSchema();

  const supabase = getAppSupabase();

  // Look at ALL of this user's memberships, not just their personal workspace.
  // A user invited to someone else's team has a row in THAT team's workspace,
  // which their own id would never return.
  const { data: memberships, error: membershipsErr } = await supabase
    .from('mi_beta_team_members')
    .select('*')
    .eq('user_email', normalized)
    .order('created_at', { ascending: true });
  // A failed lookup is UNKNOWN: raise (no write). A route answers 503 "couldn't check access" (or 500), never a
  // personal-only, fake-complete answer and never the brand-new-user upsert.
  if (membershipsErr) throw new WorkspaceAccessUnknownError();

  const all = (memberships || []) as MembershipRow[];

  // Pending invite to a TEAM workspace (not the user's own). Accept it: flip invited -> active, stamp accepted_at,
  // and make that team the user's active workspace.
  const pendingTeamInvite = all.find(
    (m) => m.status === 'invited' && m.workspace_id !== personalWorkspaceId
  );
  if (pendingTeamInvite) {
    const { data: accepted } = await supabase
      .from('mi_beta_team_members')
      .update({ status: 'active', accepted_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq('id', pendingTeamInvite.id)
      .select()
      .single();
    return { workspaceId: pendingTeamInvite.workspace_id, member: accepted || pendingTeamInvite };
  }

  // An ACTIVE shared membership is used only when it is explicit (invite / team) or solo. A membership created by the
  // old email-domain auto-join, in a workspace other people also auto-joined, is skipped: those people never invited
  // each other, so their records must not be shared.
  // Explicit memberships (invite / team / cross-domain) win over a solo domain workspace, so an older solo membership
  // never shadows a team the user was invited to.
  const candidates = all.filter((m) => m.status === 'active' && m.workspace_id !== personalWorkspaceId);
  const isExplicit = (m: MembershipRow) => !!m.invited_by || /^team-[^.@]+$/.test(m.workspace_id)
    || (!m.workspace_id.includes('@') && (normalized.split('@')[1] || '') !== m.workspace_id);
  for (const m of [...candidates.filter(isExplicit), ...candidates.filter((x) => !isExplicit(x))]) {
    const v = await membershipUsability(m, normalized, supabase);
    if (v === 'unknown') throw new WorkspaceAccessUnknownError(); // never fall back to personal on an unknown
    if (v === 'usable') return { workspaceId: m.workspace_id, member: m };
  }

  // The user's own workspace, if it already exists.
  const personal = all.find((m) => m.workspace_id === personalWorkspaceId);
  if (personal) return { workspaceId: personalWorkspaceId, member: personal };

  // An existing user whose only memberships were auto-joined: their own workspace, WITHOUT writing anything (data
  // cleanup is a separate, approved step). Their own records stay readable by user_email.
  if (all.length) {
    return {
      workspaceId: personalWorkspaceId,
      member: { workspace_id: personalWorkspaceId, user_email: normalized, role: 'owner', status: 'active', id: '' },
    };
  }

  // Brand-new user: their own workspace, keyed by their email (never their domain). They are its owner.
  const { data: member } = await supabase
    .from('mi_beta_team_members')
    .upsert({
      workspace_id: personalWorkspaceId,
      user_email: normalized,
      role: 'owner',
      status: 'active',
      accepted_at: new Date().toISOString(),
    }, { onConflict: 'workspace_id,user_email' })
    .select()
    .single();

  return { workspaceId: personalWorkspaceId, member };
}

/** A new, unguessable team workspace id (never an email domain). */
export function freshTeamWorkspaceId(): string {
  return `team-${(globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`).replace(/[^a-z0-9-]/gi, '').slice(0, 18)}`;
}

/** The team workspace `email` really owns (an owner/admin membership that may share), or null. */
export async function ownedTeamWorkspaceId(
  email: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any = getAppSupabase(),
): Promise<string | null> {
  const normalized = normalizeEmail(email);
  const { data } = await supabase.from('mi_beta_team_members').select('*').eq('user_email', normalized);
  for (const m of (data || []) as MembershipRow[]) {
    if (m.workspace_id.includes('@') || m.status !== 'active' || !['owner', 'admin'].includes(m.role)) continue;
    if (await membershipIsUsable(m, normalized, supabase)) return m.workspace_id;
  }
  return null;
}

/**
 * Provision a TEAM workspace for a user upgrading from a solo account, and
 * migrate their personal data into it. Idempotent — safe to call on every
 * upgrade and on /app load as a self-heal (the webhook sets access_team but
 * the workspace itself is created here).
 *
 * Team workspace id:
 *   - custom-domain users (eric@govcongiants.com) -> the domain ("govcongiants.com")
 *     is a natural shared id.
 *   - personal-email users (foo@gmail.com) -> a generated "team-<uuid>" id, since
 *     "gmail.com" would collide across every gmail user.
 *
 * Migration re-stamps the user's personal pipeline / teaming partners / target
 * list with the new team workspace_id so the whole team sees their prior work.
 */
export async function provisionTeamWorkspace(email: string): Promise<{ workspaceId: string; created: boolean }> {
  const normalized = normalizeEmail(email);
  await ensureAppWorkspaceSchema();
  const supabase = getAppSupabase();
  // Repair first (idempotent): a convergence an earlier call could not finish is retried here, before an existing
  // team is reused.
  await convergeBuyerTeams(normalized, supabase);

  // Already an owner/admin of a non-personal (team) workspace? Reuse it.
  const { data: memberships } = await supabase
    .from('mi_beta_team_members')
    .select('*')
    .eq('user_email', normalized);

  // Reuse only a team this user really owns: an owner/admin membership that may share (never a workspace the old
  // email-domain auto-join put them in).
  let existingTeam: MembershipRow | null = null;
  for (const m of (memberships || []) as MembershipRow[]) {
    if (m.status !== 'active' || !['owner', 'admin'].includes(m.role)) continue;
    if (m.workspace_id.includes('@')) {
      // A legacy team keyed by the owner's own email: reuse it when the owner already invited people into it (else
      // re-provisioning would split the team across two workspaces).
      if (m.workspace_id !== normalized) continue;
      const { data: invited, error: invErr } = await supabase.from('mi_beta_team_members').select('id')
        .eq('workspace_id', m.workspace_id).eq('invited_by', normalized).neq('user_email', normalized).limit(1);
      // A failed lookup is unknown (503 upstream), never "no team" (creating a new one would split the team).
      if (invErr) throw new WorkspaceAccessUnknownError();
      if (Array.isArray(invited) && invited.length) { existingTeam = m; break; }
      continue;
    }
    const v = await membershipUsability(m, normalized, supabase);
    if (v === 'unknown') throw new WorkspaceAccessUnknownError(); // never "no team" on an unknown (that would split)
    if (v === 'usable') { existingTeam = m; break; }
  }
  if (existingTeam) {
    // Make sure their personal data is migrated (self-heal), then return.
    await migratePersonalDataToWorkspace(normalized, existingTeam.workspace_id);
    return { workspaceId: existingTeam.workspace_id, created: false };
  }

  // A new team always gets a FRESH id. An email domain is never used: it may already be a workspace other people
  // joined, and two buyers on one domain must never both own it. Teammates join by invite.
  const teamWorkspaceId = freshTeamWorkspaceId();

  // Create the owner membership in the new team workspace.
  await supabase
    .from('mi_beta_team_members')
    .upsert({
      workspace_id: teamWorkspaceId,
      user_email: normalized,
      role: 'owner',
      status: 'active',
      accepted_at: new Date().toISOString(),
    }, { onConflict: 'workspace_id,user_email' });

  // Concurrent upgrades for the same buyer converge on ONE team, idempotently: every call picks the same winner (the
  // earliest ACTIVE team-<id> owner membership), moves the buyer's own records out of any losing team into the winner,
  // and removes a losing owner row only when nobody else has joined that team. Whichever call finishes last repairs.
  const winner = await convergeBuyerTeams(normalized, supabase);
  if (winner && winner !== teamWorkspaceId) {
    await migratePersonalDataToWorkspace(normalized, winner);
    return { workspaceId: winner, created: false };
  }

  await migratePersonalDataToWorkspace(normalized, teamWorkspaceId);

  return { workspaceId: teamWorkspaceId, created: true };
}

/**
 * Idempotent convergence for a buyer's duplicate provisioned teams (see provisionTeamWorkspace). Returns the winning
 * team id (earliest active team-<id> owner membership), or null when there is none. Read failures are unknown (throw).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
/** Two provisioned teams for one buyer created this close together are a race, not a choice. */
const RACE_WINDOW_MS = 10 * 60 * 1000;

/**
 * Every table a team workspace can hold rows in. A duplicate holding ANY of these (a pursuit, partner, target, contact,
 * contact link, market focus, saved workspace defaults, saved view, comment or activity) has been used and is never folded in.
 */
const WORKSPACE_RECORD_TABLES = [
  'user_pipeline', 'user_teaming_partners', 'user_target_list', 'mi_beta_contacts', 'mi_beta_contact_opportunity_links',
  'mi_beta_market_focuses', 'mi_beta_workspace_settings', 'pipeline_saved_views', 'mi_beta_comments',
  // History counts as use: a workspace whose last pursuit was deleted still holds its activity (provisioning logs none).
  'mi_beta_activity', 'mi_beta_pursuit_activity',
] as const;

/** True when nobody but the buyer is a member of the workspace and it holds no records. Read failures throw (unknown). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function isEmptySoloTeam(workspaceId: string, normalized: string, supabase: any): Promise<boolean> {
  const { data: others, error: othersErr } = await supabase.from('mi_beta_team_members').select('id').eq('workspace_id', workspaceId).neq('user_email', normalized).limit(1);
  if (othersErr) throw new WorkspaceAccessUnknownError();
  if (others && others.length) return false;
  for (const table of WORKSPACE_RECORD_TABLES) {
    const { data: rows, error: rowsErr } = await supabase.from(table).select('id').eq('workspace_id', workspaceId).limit(1);
    if (rowsErr && rowsErr.code !== '42P01' && rowsErr.code !== '42703') throw new WorkspaceAccessUnknownError(); // missing table/column is not a failure
    if (!rowsErr && rows && rows.length) return false;
  }
  return true;
}

export async function convergeBuyerTeams(normalized: string, supabase: any): Promise<string | null> {
  const { data: mine, error: mineErr } = await supabase.from('mi_beta_team_members').select('id, workspace_id, created_at, status')
    .eq('user_email', normalized).eq('role', 'owner').eq('status', 'active');
  if (mineErr) throw new WorkspaceAccessUnknownError();
  const owned = ((mine || []) as Array<{ id: string; workspace_id: string; created_at?: string | null }>)
    .filter((m) => /^team-[^.@]+$/.test(m.workspace_id))
    .sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')) || String(a.id).localeCompare(String(b.id)));
  // Only a team whose SOLE member is the buyer can be a duplicate from the race. A team anyone else has joined is a
  // real team and is never merged, moved or removed (a buyer may legitimately own several).
  const solo: typeof owned = [];
  for (const t of owned) {
    const { data: others, error: othersErr } = await supabase.from('mi_beta_team_members').select('id').eq('workspace_id', t.workspace_id).neq('user_email', normalized).limit(1);
    if (othersErr) throw new WorkspaceAccessUnknownError();
    if (!others || !others.length) solo.push(t);
  }
  if (!solo.length) return null;
  const winner = solo[0];
  const winnerAt = Date.parse(String(winner.created_at || ''));
  for (const loser of solo.slice(1)) {
    // A GENUINE race duplicate only: created by provisioning within RACE_WINDOW_MS of the winner AND holding no records
    // of its own. A solo team created later, or one the buyer has already used, is an intentionally separate workspace
    // and is never folded in. (A missing timestamp is not evidence of a race: left alone.)
    const loserAt = Date.parse(String(loser.created_at || ''));
    if (!Number.isFinite(winnerAt) || !Number.isFinite(loserAt) || Math.abs(loserAt - winnerAt) > RACE_WINDOW_MS) continue;
    if (!(await isEmptySoloTeam(loser.workspace_id, normalized, supabase))) continue;
    // Repoint the buyer's active-workspace setting off the duplicate, so it never dangles.
    // truncation-ok: the update's returned payload is never read or counted; only its error is checked.
    const { error: settingsErr } = await supabase.from('mi_beta_user_settings').update({ workspace_id: winner.workspace_id }).eq('user_email', normalized).eq('workspace_id', loser.workspace_id);
    if (settingsErr && settingsErr.code !== '42P01' && settingsErr.code !== '42703') throw new WorkspaceAccessUnknownError();
    // Race guard (#3105): PostgREST gives no transaction here, so re-check right before the removal, remove with the
    // rows returned, and re-check after. If a teammate joined or a record was saved in that window, the buyer's
    // membership row is put back exactly as it was. (The unique index on chore/one-active-owner-team-index, not applied,
    // would prevent the duplicate outright.) The settings pointer stays on the winner: the buyer is a member of both.
    if (!(await isEmptySoloTeam(loser.workspace_id, normalized, supabase))) continue;
    // truncation-ok: deletes the buyer's own membership rows in ONE workspace (one row; never near the row cap).
    const { data: removed, error: delErr } = await supabase.from('mi_beta_team_members').delete().eq('workspace_id', loser.workspace_id).eq('user_email', normalized).select('*');
    if (delErr) throw new WorkspaceAccessUnknownError();
    if (!(await isEmptySoloTeam(loser.workspace_id, normalized, supabase).catch(() => false)) && removed && removed.length) {
      const { error: restoreErr } = await supabase.from('mi_beta_team_members').insert(removed);
      if (restoreErr) throw new WorkspaceAccessUnknownError();
    }
  }
  return winner.workspace_id;
}

/**
 * Re-stamp a user's personal records (pipeline, teaming partners, target list)
 * with a team workspace_id so the team can see them. Only moves rows that are
 * still personal (workspace_id null or equal to their personal id) — never
 * steals another team's rows. Best-effort: a missing column/table is non-fatal.
 */
async function migratePersonalDataToWorkspace(email: string, teamWorkspaceId: string): Promise<void> {
  const supabase = getAppSupabase();
  const personalId = getWorkspaceId(email);
  const ownId = personalWorkspaceIdFor(email);

  // Tables that carry workspace_id + user_email and should follow the owner
  // into the team. owner_email is set so per-row ownership is preserved.
  const tables = ['user_pipeline', 'user_teaming_partners', 'user_target_list'];
  for (const table of tables) {
    try {
      // Move rows owned by this user that are still in their personal scope.
      await supabase
        .from(table)
        .update({ workspace_id: teamWorkspaceId })
        .eq('user_email', email)
        .or(`workspace_id.is.null,workspace_id.eq.${personalId},workspace_id.eq.${ownId}`);
    } catch {
      // Table may not have workspace_id (or may not exist) — skip silently.
    }
  }
}

export async function recordAppActivity({
  workspaceId,
  userEmail,
  actorEmail,
  entityType,
  entityId,
  action,
  summary,
  metadata,
}: {
  workspaceId: string;
  userEmail: string;
  actorEmail: string;
  entityType: string;
  entityId?: string;
  action: string;
  summary: string;
  metadata?: Record<string, unknown>;
}) {
  try {
    await getAppSupabase().from('mi_beta_activity').insert({
      workspace_id: workspaceId,
      user_email: normalizeEmail(userEmail),
      actor_email: normalizeEmail(actorEmail),
      entity_type: entityType,
      entity_id: entityId,
      action,
      summary,
      metadata: metadata || {},
    });
  } catch (error) {
    console.error('[MI Beta Activity] Failed to record activity:', error);
  }
}

/**
 * Coach Mode: resolve the workspace a request should operate on.
 *
 * If the caller sent `x-active-workspace` (a coach/consultant switched to a
 * client) AND is authorized for that client workspace (org_clients + an active
 * coach/org_admin membership in the same org), operate as that client. Otherwise
 * fall back to the user's own workspace (ensureWorkspaceMember).
 *
 * Drop-in for routes: `const { workspaceId } = await resolveActiveWorkspace(email, request);`
 */
export async function resolveActiveWorkspace(
  email: string,
  request: { headers: { get(name: string): string | null } },
): Promise<{ workspaceId: string; asClient: boolean }> {
  const activeWs = request.headers.get('x-active-workspace');
  if (activeWs) {
    const supabase = getAppSupabase();
    const normalized = normalizeEmail(email);
    // Is this active workspace a client of an org the user coaches/admins?
    const { data: client } = await supabase
      .from('org_clients')
      .select('org_id, assigned_coach')
      .eq('workspace_id', activeWs)
      .eq('status', 'active')
      .maybeSingle();
    if (client) {
      const { data: membership } = await supabase
        .from('org_members')
        .select('role')
        .eq('org_id', client.org_id)
        .eq('user_email', normalized)
        .eq('status', 'active')
        .in('role', ['coach', 'org_admin'])
        .maybeSingle();
      // org_admin sees any client; a coach must be the assigned one.
      const authorized = membership && (membership.role === 'org_admin' || client.assigned_coach === normalized);
      if (authorized) return { workspaceId: activeWs, asClient: true };
    }
    // Header present but not authorized → ignore it (no cross-client leak).
  }
  const { workspaceId } = await ensureWorkspaceMember(email);
  return { workspaceId, asClient: false };
}

/** Synthetic email for a client workspace's notification profile (Coach Mode). */
export function clientNotificationEmail(workspaceId: string): string {
  return `${workspaceId}@clients.getmindy.ai`;
}
