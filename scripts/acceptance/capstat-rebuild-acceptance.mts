/**
 * ACCEPTANCE: Capability Statement Rebuild v1 (design §5, PR4). Read-only: it runs the REAL rebuild (SAM cache first,
 * the warehouse, one LLM write) with the same production deps as the route, captures the DocModel WITHOUT saving it,
 * and grades every case deterministically. It exits 1 on any failure and writes a JSON + Markdown report.
 *
 * UEIs are ARGUMENTS ONLY (no customer UEI in this public repo). Run by Claude Local with prod creds in .env.local:
 *
 *   npx tsx scripts/acceptance/capstat-rebuild-acceptance.mts \
 *     --case <RICH_UEI> --case "<THIN_UEI>|Department of Veterans Affairs" \
 *     --upload-case "<UEI>|<document_id>|demo@getmindy.ai" [--out acceptance-out/capstat]
 *
 * --case UEI[|target agency]              rebuild from SAM + awards
 * --upload-case UEI|document_id|owner     rebuild with an uploaded statement owned by that Vault email (use the
 *                                         demo account and a NON-customer sample)
 * --expect-rich / --expect-thin UEI       optional: assert the history class for that UEI (rich = 50+ awards, thin = 1-3)
 */
import { config } from 'dotenv';
config({ path: '.env.local' });
import { createClient } from '@supabase/supabase-js';
import { argValue, argValues, createReport, defaultOut } from './lib/acceptance-report.mjs';

const { productionRebuildDeps } = await import('../../src/lib/capstat-rebuild/deps');
const { rebuildCapabilityStatement } = await import('../../src/lib/capstat-rebuild/run');
const { datesIn } = await import('../../src/lib/capstat-rebuild/validate');
const { gradeCapabilityStatement } = await import('../../src/lib/ask-mindy/recipes');
const { rebuildNotesMarkdown } = await import('../../src/lib/capstat-rebuild/notes-file');
type DocModel = import('../../src/lib/documents/model').DocModel;

const cases = argValues('--case').map((c) => { const [uei, agency] = c.split('|'); return { uei: uei!.trim().toUpperCase(), agency: agency?.trim() || null, doc: null as string | null, owner: null as string | null }; });
for (const c of argValues('--upload-case')) {
  const [uei, doc, owner] = c.split('|').map((x) => x.trim());
  cases.push({ uei: uei!.toUpperCase(), agency: null, doc: doc || null, owner: owner || null });
}
if (!cases.length) { console.error('Pass at least one --case UEI or --upload-case UEI|document_id|owner.'); process.exit(2); }
const expectRich = new Set(argValues('--expect-rich').map((u) => u.toUpperCase()));
const expectThin = new Set(argValues('--expect-thin').map((u) => u.toUpperCase()));
const out = argValue('--out') || defaultOut('capstat-rebuild');

const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
const report = createReport('Capability Statement Rebuild v1: acceptance');

/** Visible text of the statement (what prints), excluding the model's own stamp date and stored sources. */
function visibleText(m: DocModel): string {
  const parts: string[] = [m.title ?? '', m.subtitle ?? ''];
  for (const s of m.sections) {
    parts.push(s.heading);
    for (const b of s.blocks as unknown as Array<Record<string, unknown>>) {
      if (typeof b.text === 'string') parts.push(b.text);
      for (const it of (b.items as Array<{ text: string }> | undefined) ?? []) parts.push(it.text);
      for (const r of (b.rows as Array<Record<string, string>> | undefined) ?? []) parts.push(...Object.values(r));
    }
  }
  return parts.join('\n');
}

for (const c of cases) {
  const name = `${c.uei}${c.agency ? ` → ${c.agency}` : ''}${c.doc ? ' (with upload)' : ''}`;
  let captured: DocModel | null = null;
  const deps = productionRebuildDeps({
    db, vaultOwner: c.owner ?? 'acceptance-no-upload@invalid', callerEmail: c.owner ?? 'acceptance@getmindy.ai',
    save: async (m) => { captured = m; return { ok: true, files: [] }; }, // never written
  });
  const r = await rebuildCapabilityStatement({ uei: c.uei, targetAgency: c.agency, uploadDocumentId: c.doc }, deps);
  if (!report.check(name, 'run completed', r.ok, r.ok ? undefined : r)) continue;
  if (!r.ok || !captured) continue;
  const model: DocModel = captured;
  const n = r.notes;
  const pp = model.sections.find((s) => s.heading === 'Past Performance');
  const hasPp = !!pp && pp.blocks.length > 0;

  // 1. Structure (the recipe grader). A firm with no award row legitimately has no table: the renderer prints the
  //    "[Add a completed project …]" placeholder. Only that one finding is excused, and only then.
  //    The server's own stamp date (model.date, never printed) is left out of the graded model.
  const { date: _stamp, ...unstamped } = model;
  void _stamp;
  const grade = gradeCapabilityStatement(unstamped as never, { companyName: model.title.replace(/ Capability Statement$/, ''), ...(c.agency ? { targetAgency: c.agency } : {}) });
  const structural = grade.failures.filter((f) => hasPp || !/past performance is not a table/.test(f));
  report.check(name, 'structure: recipe grader (5 sections in order, limits, Company Data "Label: value" and cited)', structural.length === 0, structural);

  // 2. Every line the writer kept cites facts (the validator ran inside the run; this proves none slipped through).
  report.check(name, 'every line Mindy wrote cites at least one fact', n.kept.every((k) => k.sources.length > 0), n.kept.filter((k) => !k.sources.length));

  // 3. Content rules on what prints.
  const text = visibleText(model);
  report.check(name, 'no em or en dashes on the statement', !/[—–]/.test(text));
  report.check(name, 'no dates on the statement', datesIn(text).length === 0, datesIn(text));
  report.check(name, 'never "self-certified"', !/self[- ]?certif/i.test(text));
  const sbaLines = text.split('\n').filter((l) => /SBA[- ]certified/i.test(l));
  report.check(name, '"SBA-certified" only in the one wording with an active SBA record', sbaLines.every((l) => /SBA-certified \(active SBA record\)/.test(l)), sbaLines);
  const rows = hasPp ? ((pp!.blocks[0] as { rows: Array<Record<string, string>> }).rows) : [];
  report.check(name, 'every Past Performance value carries its label (obligated / current award amount / ceiling)', rows.every((x) => /\$[\d,]+ (obligated|current award amount|ceiling)$/.test(x.v ?? '')), rows.map((x) => x.v));
  report.check(name, 'Past Performance rows are award records (each cites a USAspending source)', !hasPp || ((pp!.blocks[0] as { cites?: string[] }).cites ?? []).every((id) => model.sources.find((s) => s.id === id)?.kind === 'usaspending'));

  // 4. History: unknown is never zero; thin is marked.
  if (n.history === 'Award history could not be checked') report.check(name, 'unknown history is never stated as 0', !/\b0 awards?\b|no (federal )?(awards|contracts)/i.test(text + JSON.stringify(n)));
  if (expectRich.has(c.uei)) report.check(name, 'rich firm: full history (not thin, 4 Past Performance rows)', n.history === null && rows.length === 4, { history: n.history, rows: rows.length });
  if (expectThin.has(c.uei)) report.check(name, 'thin firm: marked thin', /^Thin federal award history \([1-3] awards? found\)$/.test(n.history ?? ''), n.history);

  // 5. Upload case: the "before" is present and the upload is a declared source.
  if (c.doc) {
    report.check(name, 'upload: "before" side present', (n.before?.length ?? 0) > 0);
    report.check(name, 'upload: the statement cites the upload as a source', model.sources.some((s) => s.kind === 'upload' && s.recordId === c.doc));
  }

  report.section(name, 'Before / after', [
    '| Before (current statement) | After (rebuilt) |', '|---|---|',
    ...Array.from({ length: Math.max(n.before?.length ?? 0, n.kept.length, 1) }, (_, i) => `| ${(n.before?.[i] ?? (i === 0 && !n.before ? 'none provided' : '')).replace(/\|/g, '/')} | ${(n.kept[i]?.text ?? '').replace(/\|/g, '/')} |`),
  ].join('\n'));
  report.section(name, 'Statement (what prints)', '```\n' + text + '\n```');
  report.section(name, 'Rebuild notes', rebuildNotesMarkdown(model.title, n));
}

process.exit(report.finish(out));
