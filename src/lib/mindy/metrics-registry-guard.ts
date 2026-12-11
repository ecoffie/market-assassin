/**
 * Admin metrics and metric crons depend on the private comp/advocate/canary registry to decide who is NOT a
 * customer. When it is missing or malformed, a metric can only be wrong: excluding everyone reports 0, including
 * everyone counts advocates and the 100%-discounted billing canary as customers/MRR. So every metric entry point
 * answers this "unavailable" response BEFORE computing anything; no inner catch can fall back to a number.
 */
import { NextResponse } from 'next/server';
import { privateRegistriesAvailable } from './campaign-exclusions';

export const METRICS_REGISTRY_UNAVAILABLE = 'metrics_unavailable:exclusion_registry';

/** null when metrics may be computed; otherwise the 503 to return as-is. */
export function metricsRegistryUnavailable(): NextResponse | null {
  if (privateRegistriesAvailable()) return null;
  return NextResponse.json(
    { success: false, error: METRICS_REGISTRY_UNAVAILABLE, unavailable: true,
      message: 'Metrics unavailable: the private account registry (who is a customer) could not be read. No number is shown rather than a wrong one.' },
    { status: 503 },
  );
}
