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
export async function membershipIsUsable(
  m: MembershipRow,
  email: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any = getAppSupabase(),
): Promise<boolean> {
  const normalized = normalizeEmail(email);
  if (m.workspace_id === normalized) return true; // the user's own workspace
  if (m.invited_by) return true;
  // A provisioned team id is `team-<generated>`, never a domain (a legacy "team-example.com" is a domain).
  if (/^team-[^.@]+$/.test(m.workspace_id)) return true;
  // The old auto-join only ever used the member's OWN email domain, so a member from ANOTHER domain can only have been
  // invited or provisioned, even where an older flow left invited_by empty (measured: such rows exist).
  const domainOf = (e: string) => e.split('@')[1] || '';
  if (!m.workspace_id.includes('@') && domainOf(normalized) !== m.workspace_id) return true;
  const { data: others, error: othersErr } = await supabase
    .from('mi_beta_team_members')
    .select('user_email, status, invited_by')
    .eq('workspace_id', m.workspace_id)
    .neq('user_email', normalized);
  if (othersErr) return false; // unknown is never "solo": fail closed
  const rows = (others || []) as Array<{ user_email: string; status: string; invited_by?: string | null }>;
  if (['owner', 'admin'].includes(m.role)) {
    // The owner built a team by inviting people (invited_by, or a member from another domain).
    if (rows.some((r) => !!r.invited_by || domainOf(r.user_email) !== m.workspace_id)) return true;
    const { data: prof, error: profErr } = await supabase.from('user_profiles').select('access_team').eq('email', normalized).maybeSingle();
    if (!profErr && prof?.access_team) return true;
  }
  return !rows.some((r) => r.status === 'active'); // solo: no one else to share with
}

/** Is `email` a member of `workspaceId` whose membership may share it (see membershipIsUsable)? */
export async function isUsableMemberOf(
  email: string,
  workspaceId: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any = getAppSupabase(),
): Promise<boolean> {
  const normalized = normalizeEmail(email);
  if (workspaceId === normalized) return true;
  const { data } = await supabase
    .from('mi_beta_team_members')
    .select('*')
    .eq('workspace_id', workspaceId)
    .eq('user_email', normalized)
    .eq('status', 'active')
    .maybeSingle();
  return data ? membershipIsUsable(data as MembershipRow, normalized, supabase) : false;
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
  // A failed lookup is unknown: the user's own workspace, writing nothing (never the brand-new-user upsert).
  if (membershipsErr) {
    return { workspaceId: personalWorkspaceId, member: { workspace_id: personalWorkspaceId, user_email: normalized, role: 'owner', status: 'active', id: '' } };
  }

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
    if (await membershipIsUsable(m, normalized, supabase)) return { workspaceId: m.workspace_id, member: m };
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

  // Already an owner/admin of a non-personal (team) workspace? Reuse it.
  const { data: memberships } = await supabase
    .from('mi_beta_team_members')
    .select('*')
    .eq('user_email', normalized);

  const existingTeam = (memberships || []).find(
    (m: { workspace_id: string; role: string }) => !m.workspace_id.includes('@')
  );
  if (existingTeam) {
    // Make sure their personal data is migrated (self-heal), then return.
    await migratePersonalDataToWorkspace(normalized, existingTeam.workspace_id);
    return { workspaceId: existingTeam.workspace_id, created: false };
  }

  // Decide the team workspace id.
  const domain = normalized.split('@')[1] || '';
  const personalDomains = new Set(['gmail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'icloud.com', 'aol.com']);
  let teamWorkspaceId: string;
  // A custom domain is used as the team id only when nobody else is already in that domain workspace: buying Team never
  // makes the buyer the owner of a workspace other people auto-joined (their records would become visible).
  const { data: domainRows } = domain && !personalDomains.has(domain)
    ? await supabase.from('mi_beta_team_members').select('user_email').eq('workspace_id', domain).neq('user_email', normalized).limit(1)
    : { data: [] as unknown[] };
  if (domain && !personalDomains.has(domain) && Array.isArray(domainRows) && domainRows.length === 0) {
    teamWorkspaceId = domain; // custom domain, unclaimed: natural shared id
  } else {
    // Personal email — generate a unique team id. crypto.randomUUID is
    // available in the Node runtime these routes run under.
    teamWorkspaceId = `team-${(globalThis.crypto?.randomUUID?.() || `${normalized.split('@')[0]}-${Date.now()}`).slice(0, 18)}`;
  }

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

  await migratePersonalDataToWorkspace(normalized, teamWorkspaceId);

  return { workspaceId: teamWorkspaceId, created: true };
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
