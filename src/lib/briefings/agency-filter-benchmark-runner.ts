/**
 * Server-side runner for the preview-only synthetic before-vs-after agency-filter timing benchmark.
 * Zero DB writes, zero emails, zero customer profile reads.
 */
import {
  fetchSamOpportunitiesFromCache,
  fetchSamOpportunityNoticeSummaryFromCache,
} from '@/lib/briefings/pipelines/sam-gov';
import { buildSamGreenBriefing } from '@/lib/briefings/delivery/sam-green-email-template';
import {
  SYNTHETIC_BENCHMARK_PROFILES,
  summarizeLatencies,
  type SyntheticTimingProfile,
} from './agency-filter-benchmark';

export interface BenchmarkArmMetrics {
  totalMs: number;
  cacheFetchMs: number;
  noticeSummaryMs: number;
  buildMs: number;
  rowsReturned: number;
  rowsScanned: number | null;
  scanTruncated: boolean;
  queryStatus: string;
}

export interface BenchmarkProfileSample {
  label: string;
  workload: 'briefing' | 'alert';
  before: BenchmarkArmMetrics;
  after: BenchmarkArmMetrics;
}

export async function runAgencyFilterBenchmark(fetchLimit = 200) {
  const benchStart = Date.now();
  const samples: BenchmarkProfileSample[] = [];

  const measureOne = async (
    profile: SyntheticTimingProfile,
    agenciesSource: 'auto_seeded' | 'user_confirmed',
  ): Promise<BenchmarkArmMetrics> => {
    const t0 = performance.now();
    const cacheRes = await fetchSamOpportunitiesFromCache({
      naicsCodes: profile.naicsCodes,
      agencies: profile.agencies,
      agenciesSource,
      keywords: profile.keywords,
      limit: fetchLimit,
      savedNaics: profile.naicsCodes,
      fullMarketKeywordScan: profile.fullMarketKeywordScan,
    });
    const t1 = performance.now();
    const summary = cacheRes.queryStatus === 'error'
      ? null
      : await fetchSamOpportunityNoticeSummaryFromCache({
          naicsCodes: profile.naicsCodes,
          agencies: profile.agencies,
          agenciesSource,
          keywords: profile.keywords,
        });
    const t2 = performance.now();
    if (profile.workload === 'briefing' && cacheRes.queryStatus === 'ok') {
      buildSamGreenBriefing(
        cacheRes.opportunities,
        {
          naicsCodes: profile.naicsCodes,
          agencies: profile.agencies,
          agenciesSource,
          keywords: profile.keywords,
        },
        summary ?? undefined,
      );
    }
    const t3 = performance.now();
    return {
      totalMs: Math.round((t3 - t0) * 10) / 10,
      cacheFetchMs: Math.round((t1 - t0) * 10) / 10,
      noticeSummaryMs: Math.round((t2 - t1) * 10) / 10,
      buildMs: Math.round((t3 - t2) * 10) / 10,
      rowsReturned: cacheRes.opportunities.length,
      rowsScanned: cacheRes.marketRowsScanned ?? null,
      scanTruncated: Boolean(cacheRes.scanTruncated),
      queryStatus: cacheRes.queryStatus ?? 'unknown',
    };
  };

  for (const profile of SYNTHETIC_BENCHMARK_PROFILES) {
    const before = await measureOne(profile, 'auto_seeded');
    const after = await measureOne(profile, 'user_confirmed');
    samples.push({ label: profile.label, workload: profile.workload, before, after });
  }

  const summarize = (subset: BenchmarkProfileSample[]) => ({
    before: summarizeLatencies(subset.map((s) => s.before.totalMs)),
    after: summarizeLatencies(subset.map((s) => s.after.totalMs)),
    beforeCacheFetch: summarizeLatencies(subset.map((s) => s.before.cacheFetchMs)),
    afterCacheFetch: summarizeLatencies(subset.map((s) => s.after.cacheFetchMs)),
  });

  return {
    success: true as const,
    dryRun: true as const,
    benchmark: true as const,
    vercelEnv: process.env.VERCEL_ENV || 'local',
    elapsedMs: Date.now() - benchStart,
    summary: {
      all: summarize(samples),
      briefing: summarize(samples.filter((s) => s.workload === 'briefing')),
      alert: summarize(samples.filter((s) => s.workload === 'alert')),
    },
    samples,
  };
}
