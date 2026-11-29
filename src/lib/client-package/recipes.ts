/**
 * Client Package v1 (tasks/client-package-v1-design.md): the RECIPE REGISTRY.
 *
 * A package is one UEI in, standard sections out. Each section is a named, versioned recipe. A recipe:
 *   - declares what it needs (UEI always; a requirement only for the requirement MRR);
 *   - runs independently: one failing never blocks another;
 *   - returns a DocModel to file, plus its own grade (a deterministic check run BEFORE filing);
 *   - never files anything itself: the package runner saves through create_document in the CLIENT's scope.
 * A failed or ungraded section is "not built" with its reason in the package index, never a blank or guessed file.
 * PURE: recipes get their I/O injected.
 */
import type { DocModel } from '@/lib/documents/model';

export type RecipeId = 'capability_statement' | 'company_market_report' | 'requirement_mrr' | 'prime_list' | 'dsbs_profile' | 'action_plan' | 'how_they_buy_now';

export interface PackageInput {
  uei: string;
  targetAgency?: string | null;
  /** The client's current capability statement in their Vault, if any. */
  uploadDocumentId?: string | null;
  /** A specific requirement (requirement MRR only; Eric decision 3). */
  requirement?: Record<string, unknown> | null;
}

export interface RecipeGrade {
  pass: boolean;
  failures: string[];
}

export type RecipeResult =
  | { status: 'built'; model: DocModel; grade: RecipeGrade; notes?: unknown }
  | { status: 'not_built'; reason: string; /** Server-side only (logs); never printed in the client's index. */ detail?: string };

export interface Recipe<D = unknown> {
  id: RecipeId;
  version: number;
  /** Customer-facing section name in the package index. */
  name: string;
  /** Why the recipe does not apply to this input (e.g. no requirement for the MRR); null = it applies. */
  skipReason(input: PackageInput): string | null;
  run(input: PackageInput, deps: D): Promise<RecipeResult>;
}

/** "capability_statement@1": how a recipe version is written in the index and in document metadata. */
export const recipeRef = (r: Pick<Recipe, 'id' | 'version'>) => `${r.id}@${r.version}`;

/** Stamp the recipe, package and client on a model before it is filed (stored only, never printed). */
export function stampRecipe(model: DocModel, r: Pick<Recipe, 'id' | 'version'>, ctx: { packageId: string; clientWorkspaceId: string; uei: string }): DocModel {
  return { ...model, meta: { ...(model.meta ?? {}), recipe: { id: r.id, version: r.version, packageId: ctx.packageId, clientWorkspaceId: ctx.clientWorkspaceId, uei: ctx.uei } } };
}

/**
 * A recipe that is decided but not built yet (waiting on Eric's de-identified templates, decision 1). It never
 * runs; the index lists it as not built with this reason.
 */
export function plannedRecipe(id: RecipeId, name: string, reason: string): Recipe {
  return { id, version: 0, name, skipReason: () => reason, run: async () => ({ status: 'not_built', reason }) };
}

/** Customer-facing reasons (the package index is a client document): plain, fixed wording; detail stays in logs. */
export const REASON_FAILED_CHECKS = "didn't pass Mindy's checks, so it wasn't saved";
export const REASON_UNAVAILABLE = 'could not be built right now; try again later';

/** Run one recipe safely: a skip or a thrown error is "not built" with its reason; a failed grade is never filed. */
export async function runRecipe<D>(r: Recipe<D>, input: PackageInput, deps: D): Promise<RecipeResult> {
  const skip = r.skipReason(input);
  if (skip) return { status: 'not_built', reason: skip };
  try {
    const res = await r.run(input, deps);
    if (res.status === 'built' && !res.grade.pass) {
      const detail = res.grade.failures.join('; ');
      console.warn(`[client-package] ${recipeRef(r)} failed its checks: ${detail}`);
      return { status: 'not_built', reason: REASON_FAILED_CHECKS, detail };
    }
    return res;
  } catch (e) {
    const detail = e instanceof Error ? e.message.slice(0, 300) : String(e);
    console.warn(`[client-package] ${recipeRef(r)} could not be built: ${detail}`);
    return { status: 'not_built', reason: REASON_UNAVAILABLE, detail };
  }
}
