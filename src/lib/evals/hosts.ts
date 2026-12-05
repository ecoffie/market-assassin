/**
 * Which deployments an eval may drive (#2970, gap G1).
 *   - Previews (*.vercel.app over https) and local dev: always.
 *   - Production (getmindy.ai, www, mcp): ONLY in post-deploy mode, and only for a suite's declared no-write subset
 *     (Suite.postDeploy). Every other mode refuses production, so a paid or writing suite can never be pointed at it.
 */
export const PRODUCTION_HOSTS: readonly string[] = ['getmindy.ai', 'www.getmindy.ai', 'mcp.getmindy.ai'];

export function isProductionHost(url: string): boolean {
  try { return PRODUCTION_HOSTS.includes(new URL(url).hostname); } catch { return false; }
}

export function allowedEvalHost(url: string, opts: { postDeploy?: boolean } = {}): boolean {
  try {
    const u = new URL(url);
    if (u.hostname === 'localhost' || u.hostname === '127.0.0.1') return true;
    if (u.protocol !== 'https:') return false;
    if (u.hostname.endsWith('.vercel.app')) return true;
    return !!opts.postDeploy && PRODUCTION_HOSTS.includes(u.hostname);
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
