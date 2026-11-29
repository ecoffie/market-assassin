import { describe, it, expect, vi } from 'vitest';
import { DOC_SCHEMA, type DocModel } from '@/lib/documents/model';
import { runClientPackage, INDEX_RECIPE_ID, INDEX_NOT_SAVED, REASON_NOT_SAVED, type PackageRunDeps } from './runner';
import { plannedRecipe, type Recipe } from './recipes';
import { savedWordFile } from './store';

const model = (title: string): DocModel => ({ schema: DOC_SCHEMA, title, date: '2026-11-29', sources: [], sections: [] } as DocModel);
const built = (id: Recipe['id'], name: string): Recipe => ({ id, version: 1, name, skipReason: () => null, run: async () => ({ status: 'built', model: model(name), grade: { pass: true, failures: [] } }) });

function deps(over: Partial<PackageRunDeps> = {}) {
  const saves: Array<{ model: DocModel; revises: string | null }> = [];
  const d: PackageRunDeps = {
    clientWorkspaceId: 'ws-1',
    clientName: 'Example Client LLC',
    recipeDeps: {},
    findLatest: async (id) => (id === 'capability_statement' ? 'prev-cap' : id === INDEX_RECIPE_ID ? 'prev-index' : null),
    save: async (m, revises) => { saves.push({ model: m, revises }); return { ok: true, documentId: `doc-${saves.length}`, version: revises ? 2 : 1 }; },
    newPackageId: () => 'pkg-1',
    today: () => '2026-11-29',
    recipes: [built('capability_statement', 'Capability statement'), plannedRecipe('prime_list', 'Prime list', 'waiting on a template')],
    ...over,
  };
  return { d, saves };
}

describe('runClientPackage', () => {
  it('refuses without an authorized client scope; nothing runs or saves (never the coach’s own Vault)', async () => {
    const { d, saves } = deps({ clientWorkspaceId: null });
    expect(await runClientPackage({ uei: 'ZZTEST000001' }, d)).toMatchObject({ ok: false, error: 'client_scope_required' });
    expect(saves).toEqual([]);
  });

  it('builds each section independently, stamps it, saves it as a NEW VERSION of the client’s previous file, then the index', async () => {
    const { d, saves } = deps();
    const r = await runClientPackage({ uei: 'zztest000001' }, d);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(saves.map((s) => s.revises)).toEqual(['prev-cap', 'prev-index']); // never an overwrite, always a revision when one exists
    expect(saves[0]!.model.meta?.recipe).toEqual({ id: 'capability_statement', version: 1, packageId: 'pkg-1', clientWorkspaceId: 'ws-1', uei: 'ZZTEST000001' });
    expect(r.rows).toEqual([
      { recipe: 'capability_statement@1', name: 'Capability statement', status: 'built', documentId: 'doc-1', version: 2 },
      { recipe: 'prime_list@0', name: 'Prime list', status: 'not_built', reason: 'waiting on a template' },
    ]);
    expect(r.index).toEqual({ documentId: 'doc-2', version: 2 });
    expect(saves[1]!.model.title).toBe('Example Client LLC: client package');
  });

  it('a section that fails to save is "not built" with the reason; the others and the index still run', async () => {
    const save = vi.fn(async (m: DocModel, revises: string | null) => (m.title === 'Capability statement' ? { ok: false as const, reason: 'render_failed' } : { ok: true as const, documentId: 'idx', version: revises ? 2 : 1 }));
    const { d } = deps({ save, recipes: [built('capability_statement', 'Capability statement'), built('company_market_report', 'Company market report')] });
    const r = await runClientPackage({ uei: 'ZZTEST000001' }, d);
    expect(r.ok && r.rows.map((x) => [x.name, x.status, x.reason ?? null])).toEqual([
      ['Capability statement', 'not_built', REASON_NOT_SAVED], // never the raw error (render_failed) in the client's index
      ['Company market report', 'built', null],
    ]);
    expect(save).toHaveBeenCalledTimes(3);
  });

  it('an index that fails to save returns a fixed message, never the raw reason', async () => {
    const save = vi.fn(async (m: DocModel) => (m.title.endsWith('client package') ? { ok: false as const, reason: 'storage 503 at bucket xyz' } : { ok: true as const, documentId: 'd', version: 1 }));
    const { d } = deps({ save });
    const r = await runClientPackage({ uei: 'ZZTEST000001' }, d);
    expect(r).toMatchObject({ ok: true, index: null, indexError: INDEX_NOT_SAVED });
    expect(JSON.stringify(r)).not.toContain('bucket xyz');
  });

  it('a bad UEI is refused before anything runs', async () => {
    const { d, saves } = deps();
    expect(await runClientPackage({ uei: 'nope' }, d)).toMatchObject({ ok: false, error: 'invalid_uei' });
    expect(saves).toEqual([]);
  });
});

describe('savedWordFile', () => {
  it('reads the Word file id and the version from a create_document result', () => {
    expect(savedWordFile({ ok: true, version: 3, files: [{ format: 'pdf', document_id: 'p' }, { format: 'docx', document_id: 'w' }] })).toEqual({ documentId: 'w', version: 3 });
    expect(savedWordFile({ ok: true })).toEqual({ documentId: null, version: null });
  });
});
