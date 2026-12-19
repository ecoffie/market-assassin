import { describe, it, expect } from 'vitest';
import {
  isAllowedPreviewOrigin,
  percentile,
  summarizeLatencies,
  SYNTHETIC_BENCHMARK_PROFILES,
} from './agency-filter-benchmark';

describe('agency-filter-benchmark', () => {
  it('refuses production hosts and production vercel aliases', () => {
    for (const bad of [
      'https://getmindy.ai',
      'https://www.getmindy.ai',
      'https://mcp.getmindy.ai',
      'https://market-assassin.vercel.app',
      'https://market-assassin-eric-coffies-projects.vercel.app',
      'https://market-assassin-git-main-eric-coffies-projects.vercel.app',
      'https://example.com',
      'not-a-url',
    ]) {
      expect(isAllowedPreviewOrigin(bad).ok).toBe(false);
    }
  });

  it('accepts PR preview vercel.app hosts and localhost', () => {
    expect(
      isAllowedPreviewOrigin('https://market-assassin-git-fix-profile-ag-bcea14-eric-coffies-projects.vercel.app'),
    ).toEqual({
      ok: true,
      origin: 'https://market-assassin-git-fix-profile-ag-bcea14-eric-coffies-projects.vercel.app',
    });
    expect(isAllowedPreviewOrigin('http://localhost:3000/api/test')).toEqual({
      ok: true,
      origin: 'http://localhost:3000',
    });
  });

  it('computes p50, p95, and max accurately', () => {
    const vals = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    expect(percentile(vals, 50)).toBe(50);
    expect(percentile(vals, 95)).toBe(100);
    expect(summarizeLatencies(vals)).toEqual({ count: 10, p50Ms: 50, p95Ms: 100, maxMs: 100 });
    expect(summarizeLatencies([])).toEqual({ count: 0, p50Ms: null, p95Ms: null, maxMs: null });
  });

  it('synthetic benchmark profiles include both briefing and alert workloads', () => {
    expect(SYNTHETIC_BENCHMARK_PROFILES.some((p) => p.workload === 'briefing')).toBe(true);
    expect(SYNTHETIC_BENCHMARK_PROFILES.some((p) => p.workload === 'alert')).toBe(true);
  });
});
