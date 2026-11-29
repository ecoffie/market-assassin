/**
 * Client Package recipe: capability_statement@1, the Capability Statement Rebuild v1 run (src/lib/capstat-rebuild/*).
 * The run's own save is replaced by a capture: the package runner files the model in the client's scope.
 */
import type { DocModel } from '@/lib/documents/model';
import { rebuildCapabilityStatement, type RebuildDeps } from '@/lib/capstat-rebuild/run';
import { gradeRebuiltStatement } from '@/lib/capstat-rebuild/grade';
import type { Recipe } from './recipes';

export type CapstatRecipeDeps = Omit<RebuildDeps, 'save'>;

export const CAPABILITY_STATEMENT_RECIPE: Recipe<CapstatRecipeDeps> = {
  id: 'capability_statement',
  version: 1,
  name: 'Capability statement',
  skipReason: () => null,
  async run(input, deps) {
    let captured: DocModel | null = null;
    const r = await rebuildCapabilityStatement(
      { uei: input.uei, targetAgency: input.targetAgency ?? null, uploadDocumentId: input.uploadDocumentId ?? null },
      { ...deps, save: async (m) => { captured = m; return { ok: true, files: [] }; } },
    );
    if (!r.ok || !captured) return { status: 'not_built', reason: r.ok ? 'nothing was produced' : r.note };
    const model: DocModel = captured;
    return { status: 'built', model, grade: gradeRebuiltStatement(model), notes: r.notes };
  },
};
