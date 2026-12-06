/**
 * Done-for-you #3 — Capability statement. UEI (or a company name resolved through lookup_sam_entity, SAM cache
 * only) → the production capability-statement rebuild (src/lib/capstat-rebuild/run.ts) with a NO-OP save. The
 * rebuild itself validates every line against the firm's SAM record and award history.
 */
import type { RebuildResult } from '@/lib/capstat-rebuild/run';
import { arr, baseModel, NOT_AVAILABLE, obj, str, toolSource, type DfyResult, type ToolCaller } from './common';

export interface CapabilityInput { company: string; targetAgency?: string | null }
/** Runs the rebuild for one UEI (injected: production deps in the route, a stub in tests). */
export type Rebuilder = (uei: string, targetAgency: string | null) => Promise<RebuildResult>;

const UEI = /^[A-Z0-9]{12}$/;

function failure(title: string, text: string, cite: { tool: string; label: string }, warnings: string[]): DfyResult {
  const model = baseModel(title, 'Capability statement', [toolSource('src', cite.tool, cite.label)]);
  model.sections.push({ id: 'unavail', heading: 'Capability statement', blocks: [{ type: 'callout', id: 'unavail-c', tone: 'warning', claim: 'fact', cites: ['src'], text: `${NOT_AVAILABLE}: ${text}` }] });
  return { model, warnings };
}

export async function assembleCapabilityStatement(input: CapabilityInput, call: ToolCaller, rebuild: Rebuilder): Promise<DfyResult> {
  const raw = input.company.trim();
  const agency = input.targetAgency?.trim() || null;
  const warnings: string[] = [];
  let uei = raw.toUpperCase();

  if (!UEI.test(uei)) {
    // A company name: resolve it from Mindy's SAM cache (never live SAM).
    const look = await call('lookup_sam_entity', { name: raw, limit: 5 });
    if (!look.ok) {
      warnings.push(`lookup_sam_entity failed: ${look.error}`);
      return failure(`Capability statement: ${raw}`, 'the company lookup did not finish. Try again, or enter the 12-character UEI.', { tool: 'lookup_sam_entity', label: `name “${raw}”` }, warnings);
    }
    const entity = obj(look.result.entity);
    const matches = arr(look.result.matches);
    if (!str(entity.ueiSAM) && matches.length > 1) {
      const options = matches.slice(0, 5).map((m) => `${str(m.legalBusinessName) ?? '?'} (${str(m.ueiSAM) ?? '?'})`).join('; ');
      warnings.push(`Ambiguous company name matched ${matches.length} registrations: ${options}`);
      return failure(
        `Capability statement: ${raw}`,
        `that name matched ${matches.length} SAM registrations (${options}). Enter the exact 12-character UEI so Mindy builds the right company's statement.`,
        { tool: 'lookup_sam_entity', label: `name “${raw}”` },
        warnings,
      );
    }
    const pick = str(entity.ueiSAM) ? entity : matches[0];
    if (!pick || !str(pick.ueiSAM)) {
      warnings.push('No SAM registration matched that name in the cache.');
      return failure(`Capability statement: ${raw}`, 'Mindy found no SAM registration with that name in its SAM copy. Enter the 12-character UEI instead.', { tool: 'lookup_sam_entity', label: `name “${raw}”` }, warnings);
    }
    uei = str(pick.ueiSAM)!.toUpperCase();
  }

  let r: RebuildResult;
  try {
    r = await rebuild(uei, agency);
  } catch (err) {
    r = { ok: false, error: 'writer_failed', note: err instanceof Error ? err.message : String(err) };
  }
  if (!r.ok) {
    warnings.push(`Rebuild failed: ${r.error}`);
    return failure(`Capability statement: ${uei}`, r.note, { tool: 'capability statement rebuild', label: `UEI ${uei}` }, warnings);
  }
  for (const d of r.notes.dropped ?? []) warnings.push(`Dropped (${d.reason}): ${d.text}`);
  if (r.notes.history) warnings.push(`Award history: ${r.notes.history}`);
  return { model: r.model, warnings };
}
