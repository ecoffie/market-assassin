/**
 * Which deployments an eval may drive (#2970, gap G1).
 *   - Previews (*.vercel.app over https) and local dev: always.
 *   - Production (getmindy.ai, www, mcp, and the production project's own *.vercel.app aliases): ONLY in post-deploy mode, and only for a suite's declared no-write subset
 *     (Suite.postDeploy). Every other mode refuses production, so a paid or writing suite can never be pointed at it.
 */
/**
 * The production project's stable *.vercel.app aliases serve production, not a preview. (An immutable per-deployment
 * URL of a production deploy cannot be told apart by name: use the preview URL of the PR's own branch.)
 */
export const PRODUCTION_VERCEL_ALIASES: readonly string[] = [
  'market-assassin.vercel.app',
  'market-assassin-eric-coffies-projects.vercel.app',
  'market-assassin-git-main-eric-coffies-projects.vercel.app',
];
export const PRODUCTION_HOSTS: readonly string[] = ['getmindy.ai', 'www.getmindy.ai', 'mcp.getmindy.ai', ...PRODUCTION_VERCEL_ALIASES];

export function isProductionHost(url: string): boolean {
  try { return PRODUCTION_HOSTS.includes(new URL(url).hostname); } catch { return false; }
}

export function allowedEvalHost(url: string, opts: { postDeploy?: boolean } = {}): boolean {
  try {
    const u = new URL(url);
    if (u.hostname === 'localhost' || u.hostname === '127.0.0.1') return true;
    if (u.protocol !== 'https:') return false;
    if (PRODUCTION_HOSTS.includes(u.hostname)) return !!opts.postDeploy;
    return u.hostname.endsWith('.vercel.app');
  } catch { return false; }
}

/** The MCP origin for a base: production serves MCP on its own subdomain; elsewhere it must be given (--mcp-base). */
export function mcpOriginFor(base: string, explicit?: string): string | null {
  if (explicit) return new URL(explicit).origin;
  try {
    const h = new URL(base).hostname;
    return h === 'getmindy.ai' || h === 'www.getmindy.ai' || h === 'mcp.getmindy.ai' ? 'https://mcp.getmindy.ai' : null;
  } catch { return null; }
}
