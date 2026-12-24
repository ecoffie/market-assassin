/**
 * fetchTopForListicle — dispatch a ListicleSpec to the right rollup query.
 *
 * Shared by the /top/[slug] page and the snapshot-leaderboards cron so both rank
 * from the exact same source (the topContractorsByDimension rollup, a few MB, KV-
 * cached). Extracted so the cron's snapshot can never drift from what the page shows.
 */
import type { ListicleSpec } from '@/data/top-listicles';
import {
  getTopContractors,
  getTopContractorsByAgency,
  getTopContractorsBySubAgency,
  getTopContractorsByNaics,
  getTopContractorsBySetAside,
  getTopContractorsByState,
  type TopContractorRow,
} from './top-listicles';

export async function fetchTopForListicle(listicle: ListicleSpec, limit = 50, liveBq = false): Promise<TopContractorRow[]> {
  switch (listicle.kind) {
    case 'all':
      return getTopContractors(limit, liveBq);
    case 'agency':
      return getTopContractorsByAgency(listicle.filter || '', limit, liveBq);
    case 'sub-agency':
      return getTopContractorsBySubAgency(listicle.filterPatterns || [], limit, liveBq);
    case 'naics':
      return getTopContractorsByNaics(listicle.filter || '', limit, liveBq);
    case 'set-aside':
      return getTopContractorsBySetAside(listicle.filterPatterns || [], limit, liveBq);
    case 'state':
      return getTopContractorsByState(listicle.filter || '', limit, liveBq);
    default:
      return [];
  }
}
