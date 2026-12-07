/**
 * The in-process tool caller for the done-for-you admin tools. Same pattern as src/lib/mrr/mindy-client.ts:
 * `runMcpTool` directly (no HTTP, no billing, no credit ledger), always with `samCacheOnly` so no tool reaches
 * live SAM.gov. A throw or a timeout becomes `{ ok: false }`, which the documents render as "Not available".
 */
import { runMcpTool } from '@/lib/mcp/tool-registry';
import type { ToolCaller } from './common';

export function makeToolCaller(userEmail: string, timeoutMs = 100_000): ToolCaller {
  return async (name, args) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const run = await Promise.race([
        runMcpTool(name, args, { userEmail, samCacheOnly: true }),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out after ${Math.round(timeoutMs / 1000)}s`)), timeoutMs); }),
      ]);
      return { ok: true, result: run.result };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}
