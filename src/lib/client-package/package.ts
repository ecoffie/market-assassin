/**
 * Client Package v1: the section list and the PACKAGE INDEX document (the first file in the client's Vault).
 *
 * The index lists every section with its status, recipe version and, for a failure, the reason. Each run is a NEW
 * version (Eric decision 4): the index points to the latest file of each section and keeps the history.
 */
import { DOC_SCHEMA, type DocModel } from '@/lib/documents/model';
import { CAPABILITY_STATEMENT_RECIPE } from './capstat-recipe';
import { plannedRecipe, recipeRef, type PackageInput, type Recipe } from './recipes';

const NOT_YET = 'coming soon: not part of this package yet';

/** v1 sections, in package order. Planned recipes are listed (not built) until they ship. */
export const CLIENT_PACKAGE_V1: ReadonlyArray<Recipe<unknown>> = [
  CAPABILITY_STATEMENT_RECIPE as Recipe<unknown>,
  plannedRecipe('company_market_report', 'Company market report', 'not part of this package yet; you can create it from Ask Mindy'),
  {
    ...plannedRecipe('requirement_mrr', 'Requirement market research report', NOT_YET),
    // Decision 3: only when a specific requirement is supplied.
    skipReason: (input: PackageInput) => (input.requirement ? NOT_YET : 'no specific requirement was given'),
  },
  plannedRecipe('prime_list', 'Prime list', NOT_YET),
  plannedRecipe('dsbs_profile', 'SBA Small Business Search profile', NOT_YET),
  plannedRecipe('action_plan', 'Action plan', NOT_YET),
  plannedRecipe('how_they_buy_now', 'How They Buy Now', NOT_YET),
];

export interface IndexRow {
  recipe: string; // recipeRef
  name: string;
  status: 'built' | 'not_built';
  reason?: string | null;
  documentId?: string | null;
  version?: number | null;
}

export function indexRowFor(r: Pick<Recipe, 'id' | 'version' | 'name'>, res: { status: 'built'; documentId?: string | null; version?: number | null } | { status: 'not_built'; reason: string }): IndexRow {
  return res.status === 'built'
    ? { recipe: recipeRef(r), name: r.name, status: 'built', documentId: res.documentId ?? null, version: res.version ?? null }
    : { recipe: recipeRef(r), name: r.name, status: 'not_built', reason: res.reason };
}

export function buildPackageIndex(opts: { clientName: string; packageId: string; rows: IndexRow[]; today: string }): DocModel {
  const src = 's-package';
  const built = opts.rows.filter((r) => r.status === 'built');
  return {
    schema: DOC_SCHEMA,
    kind: 'report',
    title: `${opts.clientName}: client package`,
    subtitle: `${built.length} of ${opts.rows.length} sections built in this run`,
    date: opts.today,
    sources: [{ id: src, kind: 'tool', label: `Mindy client package run ${opts.packageId}`, recordId: opts.packageId }],
    sections: [{
      id: 'sec-sections', heading: 'Sections',
      blocks: [{
        type: 'table', id: 't-sections', claim: 'fact', cites: [src],
        columns: [{ key: 's', label: 'Section' }, { key: 'st', label: 'Status' }, { key: 'v', label: 'Recipe' }, { key: 'n', label: 'Notes' }],
        rows: opts.rows.map((r) => ({
          s: r.name,
          st: r.status === 'built' ? `Built${r.version ? ` (version ${r.version})` : ''}` : 'Not built',
          v: r.recipe,
          n: r.status === 'built' ? 'Saved in this client’s My Documents' : (r.reason ?? ''),
        })),
      }],
    }],
    meta: { recipe: { id: 'client_package_index', version: 1, packageId: opts.packageId } },
  } as DocModel;
}
