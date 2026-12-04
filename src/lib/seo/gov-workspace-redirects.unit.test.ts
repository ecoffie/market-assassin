import { describe, expect, it } from 'vitest';
import nextConfig from '../../../next.config';
import { GOV_WORKSPACE_REDIRECTS, govWorkspaceRedirects } from './gov-workspace-redirects';

type Redirect = { source: string; destination: string; permanent?: boolean; has?: unknown };

describe('old government market-research pages redirect to /app/market-research', () => {
  it('/agency (broken sign-in) and /gov/market-research (old workspace) both go to the current workspace', () => {
    expect(GOV_WORKSPACE_REDIRECTS).toEqual({ '/agency': '/app/market-research', '/gov/market-research': '/app/market-research' });
  });

  it('temporary (307) and not host-scoped', () => {
    const r = govWorkspaceRedirects();
    expect(r.every((x) => x.permanent === false && !('has' in x))).toBe(true);
  });

  it('is wired into next.config, is the FIRST rule for each source, and never loops', async () => {
    const list = (await nextConfig.redirects!()) as Redirect[];
    for (const [source, destination] of Object.entries(GOV_WORKSPACE_REDIRECTS)) {
      const first = list.find((r) => r.source === source);
      expect(first?.destination).toBe(destination);
      expect(first?.permanent).toBe(false);
    }
    expect(list.find((r) => r.source === '/app/market-research')).toBeUndefined();
  });
});
