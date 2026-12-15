import { describe, expect, it } from 'vitest';
import {
  MAX_PLAN_IDS, mergeList, newManifest, overlappingNotices, oversizedPlanLists, planPipelineRow, rekeyStoragePath, runConsolidation, verifyPlan,
  type Db, type Entitlements, type Filter, type Manifest, type Plan, type RunDeps,
} from './account-consolidation';

const FROM = 'pat@acme-example.com';
const TO = 'pat.personal@gmail.com';
const WS = 'acme-example.com';

describe('mergeList', () => {
  it('keeps every destination value and appends new source values once', () => {
    expect(mergeList(['541512', '236220'], ['236220', '238210'])).toEqual(['541512', '236220', '238210']);
  });
  it('dedupes keywords case-insensitively and drops blanks', () => {
    expect(mergeList(['Roofing'], ['roofing', ' HVAC ', ''])).toEqual(['Roofing', 'HVAC']);
  });
  it('handles null on either side', () => {
    expect(mergeList(null, ['a'])).toEqual(['a']);
    expect(mergeList(['a'], null)).toEqual(['a']);
  });
});

describe('rekeyStoragePath', () => {
  it('moves the source prefix to the destination prefix', () => {
    expect(rekeyStoragePath(`${FROM}/resumes/1-cv.pdf`, FROM, TO)).toBe(`${TO}/resumes/1-cv.pdf`);
  });
  it('refuses a path outside the source prefix', () => {
    expect(rekeyStoragePath('someone@else.com/x.pdf', FROM, TO)).toBeNull();
    expect(rekeyStoragePath(null, FROM, TO)).toBeNull();
  });
});

describe('planPipelineRow', () => {
  it('moves a row from the approved company workspace into the destination personal workspace', () => {
    expect(planPipelineRow({ id: '1', user_email: FROM, owner_email: FROM, workspace_id: WS }, FROM, TO, WS))
      .toEqual({ id: '1', user_email: TO, owner_email: TO, workspace_id: TO });
  });
  it('refuses the company workspace when it was not approved', () => {
    expect(() => planPipelineRow({ id: '1', user_email: FROM, owner_email: FROM, workspace_id: WS }, FROM, TO, null)).toThrow(/not approved/);
  });
  it('refuses an approved workspace that is not the source\'s own domain', () => {
    expect(() => planPipelineRow({ id: '1', user_email: FROM, owner_email: FROM, workspace_id: 'other.com' }, FROM, TO, 'other.com')).toThrow(/own domain/);
  });
  it('keeps a legacy null workspace null and a null owner null', () => {
    expect(planPipelineRow({ id: '2', user_email: FROM, owner_email: null, workspace_id: null }, FROM, TO, WS))
      .toEqual({ id: '2', user_email: TO, owner_email: null, workspace_id: null });
  });
  it('keeps a third-party owner', () => {
    expect(planPipelineRow({ id: '3', user_email: FROM, owner_email: 'boss@acme-example.com', workspace_id: WS }, FROM, TO, WS).owner_email)
      .toBe('boss@acme-example.com');
  });
  it('refuses a row in someone else\'s workspace', () => {
    expect(() => planPipelineRow({ id: '4', user_email: FROM, owner_email: FROM, workspace_id: 'team-123' }, FROM, TO, WS)).toThrow(/does not own/);
  });
  it('refuses a row that is not the source account\'s', () => {
    expect(() => planPipelineRow({ id: '5', user_email: 'x@y.com', owner_email: null, workspace_id: null }, FROM, TO, WS)).toThrow(/not the source/);
  });
});

// ─── In-memory harness ──────────────────────────────────────────────────────

type Row = Record<string, unknown>;

function fakeDb(seed: Record<string, Row[]>) {
  const tables: Record<string, Row[]> = structuredClone(seed);
  const failures: Array<{ table: string; times: number; silent?: boolean }> = [];
  const match = (r: Row, f: Filter) =>
    Object.entries(f.eq ?? {}).every(([k, v]) => r[k] === v) && (f.isNull ?? []).every((k) => r[k] === null || r[k] === undefined) && (!f.in || f.in.values.includes(String(r[f.in.col])));
  const db: Db = {
    async select<T>(table: string, _cols: string, f: Filter) {
      return (tables[table] ?? []).filter((r) => match(r, f)).map((r) => ({ ...r })) as T[];
    },
    async update(table, patch, f) {
      const fail = failures.find((x) => x.table === table && x.times > 0);
      if (fail) {
        fail.times--;
        if (fail.silent) return 0;
        throw new Error(`injected failure on ${table}`);
      }
      let n = 0;
      for (const r of tables[table] ?? []) if (match(r, f)) { Object.assign(r, patch); n++; }
      return n;
    },
  };
  return { db, tables, failOn: (table: string, times = 1, silent = false) => failures.push({ table, times, silent }) };
}

function fakeEntitlements(start: Record<string, boolean>, opts: { trialOnly?: boolean; revokeUnknown?: boolean } = {}) {
  const pro = { ...start };
  const calls: string[] = [];
  const e: Entitlements = {
    async grant(email) { calls.push(`grant:${email}`); pro[email] = true; },
    async revoke(email) { calls.push(`revoke:${email}`); pro[email] = false; },
    async level(email) {
      if (opts.revokeUnknown && calls.includes(`revoke:${email}`)) return 'unknown';
      return pro[email] ? (opts.trialOnly ? 'pro-trial' : 'pro-paid') : 'free';
    },
  };
  return { e, pro, calls };
}

function seed() {
  return {
    user_notification_settings: [{ id: 'ns-to', user_email: TO, naics_codes: ['1'], psc_codes: [], keywords: [] }],
    user_business_profiles: [{ id: 'bp1', user_email: FROM }],
    saved_searches: [{ id: 's1', user_email: FROM }],
    daily_saved_search_snapshots: [{ id: 'sn1', user_email: FROM }],
    user_identity_profile: [{ user_email: FROM }],
    user_past_performance: [{ id: 'pp1', user_email: FROM }],
    user_capabilities_library: [],
    user_team_members: [{ id: 't1', user_email: FROM, resume_storage_path: `${FROM}/resumes/a.pdf` }, { id: 't2', user_email: FROM, resume_storage_path: null }],
    user_boilerplate_docs: [{ id: 'd1', user_email: FROM, storage_path: `${FROM}/doc.pdf` }],
    user_pipeline: [
      { id: 'p1', user_email: FROM, owner_email: FROM, workspace_id: WS },
      { id: 'p2', user_email: FROM, owner_email: null, workspace_id: null },
    ],
    pursuit_documents: [{ id: 'pd1', pipeline_id: 'p1', user_email: FROM }, { id: 'pd2', pipeline_id: 'p2', user_email: FROM }],
    pursuit_change_log: [{ id: 'c1', user_email: FROM }],
  };
}

function plan(): Plan {
  const original = seed().user_pipeline;
  return {
    from: FROM, to: TO, approval: 'ticket-1', approvedWorkspace: WS,
    original: { destinationPro: 'free', sourcePro: 'pro-paid', settings: { id: 'ns-to', naics_codes: ['1'], psc_codes: [], keywords: [] } },
    settings: { id: 'ns-to', naics_codes: ['1', '2'], psc_codes: ['R499'], keywords: ['roofing'] },
    businessProfiles: ['bp1'],
    watchlist: { searches: ['s1'], snapshots: ['sn1'] },
    vault: {
      identity: true,
      rows: { user_past_performance: ['pp1'], user_capabilities_library: [], user_team_members: ['t1', 't2'], user_boilerplate_docs: ['d1'] },
      files: [
        { table: 'user_team_members', col: 'resume_storage_path', id: 't1', src: `${FROM}/resumes/a.pdf`, dst: `${TO}/resumes/a.pdf` },
        { table: 'user_boilerplate_docs', col: 'storage_path', id: 'd1', src: `${FROM}/doc.pdf`, dst: `${TO}/doc.pdf` },
      ],
    },
    pipeline: {
      original,
      patches: original.map((r) => planPipelineRow(r, FROM, TO, WS)),
      documents: ['pd1', 'pd2'],
      changes: ['c1'],
    },
  };
}

function harness(opts: { trialOnly?: boolean; revokeUnknown?: boolean; copyFails?: boolean; saveFailsAt?: number } = {}) {
  const store = fakeDb(seed());
  const ent = fakeEntitlements({ [FROM]: true, [TO]: false }, opts);
  const copied: string[] = [];
  const objects = new Set<string>(); // the fake Vault bucket
  const fenced: string[][] = [];
  let saves = 0;
  const saved: Manifest[] = [];
  const deps: RunDeps = {
    db: store.db,
    entitlements: ent.e,
    files: {
      async copyVerified(src, dst) { if (opts.copyFails) throw new Error('digest mismatch'); copied.push(`${src}->${dst}`); objects.add(dst); return { sha256: 'abc' }; },
      async exists(path) { return objects.has(path); },
    },
    fence: async (owners, fn) => { fenced.push(owners); return fn(); },
    manifests: { async save(m) { saves++; if (opts.saveFailsAt === saves) throw new Error('disk full'); saved.push(structuredClone(m)); } },
  };
  return { store, ent, deps, copied, objects, fenced, saved };
}

describe('runConsolidation', () => {
  it('moves everything, verifies, and only then revokes the source', async () => {
    const h = harness();
    const m = await runConsolidation(newManifest(plan()), h.deps);
    expect(h.ent.calls).toEqual([`grant:${TO}`, `revoke:${FROM}`]);
    expect(await verifyPlan(h.store.db, plan(), h.deps.files)).toEqual([]);
    expect(h.store.tables.user_team_members[0]).toMatchObject({ user_email: TO, resume_storage_path: `${TO}/resumes/a.pdf` });
    expect(h.store.tables.user_pipeline[0]).toMatchObject({ user_email: TO, owner_email: TO, workspace_id: TO });
    expect(h.fenced).toEqual([[FROM, TO]]);
    expect(Object.keys(m.progress)).toEqual(['pro-on', 'settings', 'business-profile', 'watchlist', 'vault', 'pipeline', 'verify', 'pro-off']);
  });

  it('a resume after the Vault moved keeps a resume file the user replaced in between, and still revokes', async () => {
    const h = harness();
    h.store.failOn('pursuit_documents');
    const m = newManifest(plan());
    await expect(runConsolidation(m, h.deps)).rejects.toThrow();
    expect(m.progress.vault).toBeDefined();
    h.store.tables.user_team_members[0].resume_storage_path = `${TO}/resumes/replaced.pdf`;
    h.objects.add(`${TO}/resumes/replaced.pdf`);
    await runConsolidation(m, h.deps);
    expect(h.store.tables.user_team_members[0]).toMatchObject({ user_email: TO, resume_storage_path: `${TO}/resumes/replaced.pdf` });
    expect(h.ent.calls.at(-1)).toBe(`revoke:${FROM}`);
  });

  it('a pursuit an earlier attempt moved keeps the workspace the user changed it to', async () => {
    const h = harness();
    h.store.failOn('pursuit_documents');
    const m = newManifest(plan());
    await expect(runConsolidation(m, h.deps)).rejects.toThrow();
    h.store.tables.user_pipeline[0].workspace_id = 'team-ws';
    await runConsolidation(m, h.deps);
    expect(h.store.tables.user_pipeline[0]).toMatchObject({ user_email: TO, workspace_id: 'team-ws' });
    expect(h.ent.calls.at(-1)).toBe(`revoke:${FROM}`);
  });

  it('verify refuses a replacement path that is missing from the bucket or outside the destination Vault', async () => {
    for (const [path, inBucket] of [[`${TO}/resumes/ghost.pdf`, false], ['someone.else@x.com/resumes/a.pdf', true]] as const) {
      const h = harness();
      h.store.failOn('pursuit_documents');
      const m = newManifest(plan());
      await expect(runConsolidation(m, h.deps)).rejects.toThrow();
      h.store.tables.user_team_members[0].resume_storage_path = path;
      if (inBucket) h.objects.add(path);
      await expect(runConsolidation(m, h.deps)).rejects.toThrow(/verify failed/);
      expect(h.ent.calls).not.toContain(`revoke:${FROM}`);
    }
  });

  it('an unfinished pipeline step stops on a source row whose workspace changed, instead of overwriting it', async () => {
    const h = harness();
    h.store.failOn('user_pipeline');
    const m = newManifest(plan());
    await expect(runConsolidation(m, h.deps)).rejects.toThrow();
    const row = h.store.tables.user_pipeline[0];
    expect(row.user_email).toBe(FROM);
    row.workspace_id = 'other-team-ws';
    await expect(runConsolidation(m, h.deps)).rejects.toThrow(/reconcile by hand/);
    expect(h.store.tables.user_pipeline[0]).toMatchObject({ user_email: FROM, workspace_id: 'other-team-ws' });
    expect(h.ent.calls).not.toContain(`revoke:${FROM}`);
  });

  it('completion needs a confirmed revoke: an unknown source level leaves pro-off unrecorded', async () => {
    const h = harness({ revokeUnknown: true });
    const m = newManifest(plan());
    await expect(runConsolidation(m, h.deps)).rejects.toThrow(/not confirmed revoked/);
    expect(m.progress['pro-off']).toBeUndefined();
    expect(m.attempts.at(-1)).toMatchObject({ failedStep: 'pro-off' });
  });

  it('a resume keeps targeting the destination added after the first attempt', async () => {
    const h = harness();
    h.store.failOn('saved_searches');
    const m = newManifest(plan());
    await expect(runConsolidation(m, h.deps)).rejects.toThrow();
    const row = h.store.tables.user_notification_settings[0];
    row.keywords = [...(row.keywords as string[]), 'solar'];
    row.naics_codes = [...(row.naics_codes as string[]), '9'];
    await runConsolidation(m, h.deps);
    expect(h.store.tables.user_notification_settings[0]).toMatchObject({
      naics_codes: ['1', '2', '9'], psc_codes: ['R499'], keywords: ['roofing', 'solar'],
    });
    expect(h.ent.calls.at(-1)).toBe(`revoke:${FROM}`);
  });

  it('pipeline parents move but documents fail: no revoke; a resume moves the documents from the planned ids', async () => {
    const h = harness();
    h.store.failOn('pursuit_documents', 1);
    const manifest = newManifest(plan());
    await expect(runConsolidation(manifest, h.deps)).rejects.toThrow(/injected failure on pursuit_documents/);
    expect(h.ent.calls).toEqual([`grant:${TO}`]); // source still Pro
    expect(h.ent.pro[FROM]).toBe(true);
    expect(h.store.tables.user_pipeline.every((r) => r.user_email === TO)).toBe(true); // parents already moved
    expect(h.store.tables.pursuit_documents.every((r) => r.user_email === FROM)).toBe(true);
    expect(manifest.attempts.at(-1)).toMatchObject({ failedStep: 'pipeline' });
    expect(manifest.progress['pipeline']).toBeUndefined();

    // Resume with the SAME manifest: no source parents remain, documents still move.
    await runConsolidation(manifest, h.deps);
    expect(h.store.tables.pursuit_documents.every((r) => r.user_email === TO)).toBe(true);
    expect(h.ent.calls.at(-1)).toBe(`revoke:${FROM}`);
  });

  it('a document update that silently changes nothing is caught by verify, and the source keeps Pro', async () => {
    const h = harness();
    h.store.failOn('pursuit_documents', 1, true);
    await expect(runConsolidation(newManifest(plan()), h.deps)).rejects.toThrow(/verify failed/);
    expect(h.ent.calls).not.toContain(`revoke:${FROM}`);
    expect(h.ent.pro[FROM]).toBe(true);
  });

  it('a file that does not verify stops the Vault step before any row points at a new path', async () => {
    const h = harness({ copyFails: true });
    await expect(runConsolidation(newManifest(plan()), h.deps)).rejects.toThrow(/digest mismatch/);
    expect(h.store.tables.user_team_members[0]).toMatchObject({ user_email: FROM, resume_storage_path: `${FROM}/resumes/a.pdf` });
    expect(h.store.tables.user_boilerplate_docs[0]).toMatchObject({ user_email: FROM, storage_path: `${FROM}/doc.pdf` });
    expect(h.ent.calls).not.toContain(`revoke:${FROM}`);
  });

  it('destination Pro that only resolves as a trial stops before any data moves', async () => {
    const h = harness({ trialOnly: true });
    await expect(runConsolidation(newManifest(plan()), h.deps)).rejects.toThrow(/did not verify/);
    expect(h.store.tables.saved_searches[0].user_email).toBe(FROM);
  });

  it('a manifest that cannot be saved stops the run', async () => {
    const h = harness({ saveFailsAt: 1 });
    await expect(runConsolidation(newManifest(plan()), h.deps)).rejects.toThrow(/disk full/);
    expect(h.store.tables.user_notification_settings[0].psc_codes).toEqual([]);
  });
});

describe('oversizedPlanLists', () => {
  it('passes a plan whose every id list fits one read', () => {
    expect(oversizedPlanLists(plan())).toEqual([]);
  });
  it('names each list at or over the limit, including Vault tables', () => {
    const p = plan();
    p.watchlist.snapshots = Array.from({ length: MAX_PLAN_IDS }, (_, i) => `s${i}`);
    p.vault.rows.user_team_members = Array.from({ length: 1000 }, (_, i) => `t${i}`);
    expect(oversizedPlanLists(p)).toEqual([`watchlist.snapshots=${MAX_PLAN_IDS}`, 'vault.user_team_members=1000']);
  });
});

describe('overlappingNotices', () => {
  it('finds notices both accounts track, once each, ignoring nulls', () => {
    expect(overlappingNotices(['n1', 'n2', null, 'n2'], ['n2', null, 'n3'])).toEqual(['n2']);
    expect(overlappingNotices(['n1'], [])).toEqual([]);
  });
});
