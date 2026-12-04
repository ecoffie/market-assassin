/**
 * The scheduled live smoke must fail closed (Reviewer A on #2891). The live tests skip when
 * MCP_LIVE_URL is unset so PR CI stays deterministic, which means a job with a missing secret
 * would run zero tests and pass. When the caller marks the run as required (MCP_LIVE_REQUIRED=1),
 * a missing URL or token is an error instead. Only variable NAMES are reported, never values.
 */
export function liveEnvProblem(env: Record<string, string | undefined>): string | null {
  if (env.MCP_LIVE_REQUIRED !== '1') return null;
  const missing = ['MCP_LIVE_URL', 'MCP_LIVE_TOKEN'].filter((k) => !(env[k] ?? '').trim());
  return missing.length ? `live smoke is required but ${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} empty, so it would check nothing` : null;
}

/**
 * generate_market_report persists a market_reports row and mints a public /reports link on every
 * call, and it is the most expensive tool in the set. It runs only when the caller opts in.
 */
export function liveWritesAllowed(env: Record<string, string | undefined>): boolean {
  return env.MCP_LIVE_ALLOW_WRITES === '1';
}
