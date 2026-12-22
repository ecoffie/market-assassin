import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** A frozen real pull request body, read as the merge-gate reads it (verbatim, at the head the gate failed on). */
export const hardGatesFixtureBody = (name: string): string => readFileSync(join(__dirname, name), 'utf8');

/**
 * Two lines of src/lib/opportunities/find-opportunities.ts, verbatim from the head of #3630 (d842e16abe95d4aa4cbdc2ac412b44dc59c5e2df,
 * lines 99 and 2057): the Coming back horizon calls the USASpending competition lookup, which the body's "reads the DB
 * only, no award lookup" sentence denied.
 */
export const FIND_OPPORTUNITIES_3630 = [
  "import { classifyCompetition, competitionCounts, rankWindowCompetedFirst, compactCompetition, usaspendingCompetitionLookup, type CompetitionLookup, type CompetitionClass, type CompetitionFacts } from './competition-facts';",
  '',
  'export async function runFind(client: unknown, deps: { competitionLookup?: unknown }, interpreted: unknown, limit: number, offset: number, comingBack: boolean) {',
  '  return comingBack',
  '        ? await queryComingBack(client, interpreted, limit, deps.competitionLookup === undefined ? usaspendingCompetitionLookup : deps.competitionLookup, offset)',
  '    : null;',
  '}',
  '',
].join('\n');
