/**
 * The /api/forecasts list total (#1673, production check on #3258).
 *
 * A count is a MEASUREMENT only where Mindy holds a forecast publisher for the requested buyer. When the canonical
 * Forecast coverage is 'unestablished' (no requested buyer is covered — e.g. NOAA), the count query still succeeds
 * and returns 0, but that 0 is not a measurement: the total is UNKNOWN (null). A failed count is null too.
 * Same rule as MCP get_agency_forecasts (src/mcp/tools/forecasts.ts: unestablished → total null).
 */
export function forecastListTotal(count: number | null | undefined, coverage: string | null | undefined): number | null {
  if (coverage === 'unestablished') return null;
  return typeof count === 'number' ? count : null;
}
