/**
 * Capability Statement Rebuild v1: the run function (design §6). One firm, one run, injected I/O:
 *
 *   SAM entity (cache-first) ─┐
 *   firm award history ───────┼─► fact sheet ─► writer (LLM, prose only, cited) ─► validator ─► DocModel ─► save
 *   uploaded statement ───────┘                                                                └─► Rebuild notes
 *
 * Nothing is written when the firm can't be identified or the writer fails: the run returns why. Unknown award history
 * is passed through as unknown (the statement keeps the Past Performance placeholder; the notes say it could not be
 * checked), never as zero.
 */
import type { SAMEntity } from '@/lib/sam/entity-api';
import type { DocModel } from '@/lib/documents/model';
import { buildFactSheet, type AwardHistory, type SamInput, type UploadInput } from './facts';
import { composeDocModel, parseWriterOutput, rebuildNotes, selectAwards, validateWriter, writerPrompt, type RebuildNotes } from './compose';
import type { FirmAwardHistory } from './firm-awards';

const SOCIO = /veteran|wom[ae]n|minority|disadvantaged|hubzone|8\s*\(a\)/i;
const PROGRAM_OF = (t: string): string | null => /hubzone/i.test(t) ? 'HUBZone' : /8\s*\(a\)/i.test(t) ? '8(a)' : /economically disadvantaged wom/i.test(t) ? 'EDWOSB' : /wom[ae]n/i.test(t) ? 'WOSB' : null;

/** SAM entity → fact-sheet input. Business types are the socio-economic ones only, minus programs SAM certifies. */
export function samInputFromEntity(e: SAMEntity): SamInput {
  const certs = (e.certificationStatus ?? []).map((c) => ({ program: c.program, status: c.status, basis: c.basis, exit: c.exit_date }));
  const certified = new Set<string>(certs.filter((c) => c.status !== 'not_listed').map((c) => c.program));
  const primary = e.primaryNaics || e.naicsList?.find((n) => n.isPrimary)?.naicsCode || null;
  return {
    uei: e.ueiSAM,
    legalName: e.legalBusinessName || null,
    cage: e.cageCode || null,
    primaryNaics: primary,
    naics: (e.naicsList ?? []).map((n) => ({ code: n.naicsCode, description: n.naicsDescription ?? null })),
    psc: (e.pscList ?? []).map((p) => ({ code: p.pscCode, description: p.pscDescription ?? null })),
    certifications: certs,
    businessTypes: [...new Set((e.businessTypes ?? []).filter((t) => SOCIO.test(t)).filter((t) => { const p = PROGRAM_OF(t); return !p || !certified.has(p); }))],
    pocs: (e.pointsOfContact ?? []).filter((p) => !/government/i.test(p.type ?? '')),
    website: e.entityUrl || null,
  };
}

export interface UploadedStatement extends UploadInput {
  poc?: { name?: string; title?: string; phone?: string; email?: string; website?: string } | null;
}

export interface RebuildDeps {
  sam: (uei: string) => Promise<SAMEntity | null | 'unavailable'>;
  awards: (uei: string) => Promise<FirmAwardHistory>;
  upload: (documentId: string) => Promise<UploadedStatement | null>;
  writer: (prompt: { system: string; user: string }) => Promise<string>;
  save: (model: DocModel) => Promise<{ ok: true; files: unknown[]; documentId?: string } | { ok: false; error: string; note?: string }>;
  today: () => string;
}

export interface RebuildInput {
  uei: string;
  targetAgency?: string | null;
  uploadDocumentId?: string | null;
}

export type RebuildResult =
  | { ok: true; files: unknown[]; notes: RebuildNotes; model: DocModel }
  | { ok: false; error: 'invalid_uei' | 'sam_unavailable' | 'entity_not_found' | 'upload_not_found' | 'writer_failed' | 'save_failed'; note: string };

export async function rebuildCapabilityStatement(input: RebuildInput, deps: RebuildDeps): Promise<RebuildResult> {
  const uei = String(input.uei || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{12}$/.test(uei)) return { ok: false, error: 'invalid_uei', note: 'Enter the 12-character SAM UEI.' };
  const targetAgency = input.targetAgency?.trim() || null;

  const [entity, firm, upload] = await Promise.all([
    deps.sam(uei).catch(() => 'unavailable' as const),
    deps.awards(uei).catch((): FirmAwardHistory => ({ history: { state: 'unknown', reason: 'award_history_unavailable' }, totalAwards: null })),
    input.uploadDocumentId ? deps.upload(input.uploadDocumentId).catch(() => null) : Promise.resolve(null),
  ]);
  if (entity === 'unavailable') return { ok: false, error: 'sam_unavailable', note: 'SAM.gov could not be reached, so the statement was not rebuilt. Try again shortly.' };
  if (!entity) return { ok: false, error: 'entity_not_found', note: 'No SAM registration was found for that UEI.' };
  if (input.uploadDocumentId && !upload) return { ok: false, error: 'upload_not_found', note: 'The uploaded statement could not be read.' };

  const sam = samInputFromEntity(entity);
  const selected = firm.history.state === 'known' ? selectAwards(firm.history.awards, sam, targetAgency) : [];
  // The sheet carries only the selected awards as facts; the history count is the warehouse's full count.
  const history: AwardHistory = firm.history.state === 'known' ? { state: 'known', awards: selected } : firm.history;
  const sheet = buildFactSheet({ sam, history, upload: upload ? { documentId: upload.documentId, fileName: upload.fileName, claims: upload.claims } : null });
  if (firm.history.state === 'known') {
    const count = firm.totalAwards ?? firm.history.awards.length;
    sheet.history = { state: 'known', count, thin: count <= 2 };
  }

  let raw: string;
  try {
    raw = await deps.writer(writerPrompt(sheet, targetAgency));
  } catch {
    return { ok: false, error: 'writer_failed', note: 'The statement could not be written right now. Nothing was saved.' };
  }
  const out = parseWriterOutput(raw);
  if (!out) return { ok: false, error: 'writer_failed', note: 'The statement could not be written right now. Nothing was saved.' };
  const writer = validateWriter(out, sheet);

  const composeInput = { sheet, sam, writer, selectedAwards: selected, upload: upload ? { documentId: upload.documentId, fileName: upload.fileName, poc: upload.poc ?? null } : null };
  const model = composeDocModel(composeInput, deps.today());
  const saved = await deps.save(model).catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : 'save_failed' }));
  if (!saved.ok) return { ok: false, error: 'save_failed', note: 'The rebuilt statement could not be saved. Nothing was changed.' };
  return { ok: true, files: saved.files, notes: rebuildNotes(composeInput, targetAgency, upload ? upload.claims : null), model };
}
