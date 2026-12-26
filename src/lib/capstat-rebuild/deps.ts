/**
 * The production I/O for a rebuild run, shared by the route and the acceptance script so both exercise the SAME
 * reads: the SAM company row, the firm's awards from the warehouse, the upload from the owner's Vault, one
 * sensitive-class LLM write. The caller supplies `save` (the route saves through create_document; the acceptance
 * script captures the model without writing).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { callLLM } from '@/lib/llm/call-llm';
import { lookupSamEntity } from '@/mcp/tools/sam-entity';
import { fetchFirmAwardHistory } from './firm-awards';
import { uploadedStatementFrom } from './upload-claims';
import type { RebuildDeps } from './run';

/** The company row from `sam_entities`. Null = not in the copy; an unreadable table is 'unavailable'. */
export async function samCacheFirst(uei: string): ReturnType<RebuildDeps['sam']> {
  try {
    const r = await lookupSamEntity({ uei });
    return r.entity ?? (r._meta.lookup_status === 'lookup_failed' ? 'unavailable' : null);
  } catch {
    return 'unavailable';
  }
}

export function productionRebuildDeps(opts: { db: SupabaseClient; vaultOwner: string; callerEmail: string; save: RebuildDeps['save'] }): RebuildDeps {
  return {
    sam: samCacheFirst,
    awards: (u) => fetchFirmAwardHistory(u),
    upload: async (id) => {
      const { data, error } = await opts.db.from('user_boilerplate_docs')
        .select('id, original_filename, extracted_text')
        .eq('id', id).eq('user_email', opts.vaultOwner).is('archived_at', null).maybeSingle();
      if (error || !data) return null;
      return uploadedStatementFrom(data as { id: string; original_filename: string | null; extracted_text: string | null });
    },
    writer: async ({ system, user }) => (await callLLM({
      system, user, json: true, temperature: 0.1, maxTokens: 2500, job: 'drafting',
      // The customer's own statement and registration: no-training providers only (Trust 3.1).
      dataClass: 'sensitive', tool: 'capstat_rebuild', userEmail: opts.callerEmail,
    })).text,
    save: opts.save,
    today: () => new Date().toISOString().slice(0, 10),
  };
}
