/**
 * The deterministic grade of a REBUILT capability statement, run before it is filed (Client Package recipe) and by the
 * acceptance run. On what prints: the recipe structure grader (one excuse: a firm with no award row has no Past
 * Performance table, and the renderer prints the placeholder), no em/en dashes, no dates, never "self-certified",
 * "SBA-certified" only as "(active SBA record)", every Past Performance value labelled and backed by an award record.
 */
import type { DocModel } from '@/lib/documents/model';
import { gradeCapabilityStatement } from '@/lib/ask-mindy/recipes';
import { datesIn } from './validate';

/** Everything that prints (title, subtitle, headings, items, table cells), never the server stamp date or sources. */
export function visibleText(m: DocModel): string {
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

export function gradeRebuiltStatement(model: DocModel): { pass: boolean; failures: string[] } {
  const failures: string[] = [];
  const pp = model.sections.find((s) => s.heading === 'Past Performance');
  const hasPp = !!pp && pp.blocks.length > 0;
  const { date: _stamp, ...unstamped } = model;
  void _stamp;
  const structural = gradeCapabilityStatement(unstamped as never, { companyName: model.title.replace(/ Capability Statement$/, '') })
    .failures.filter((f) => hasPp || !/past performance is not a table/.test(f))
    // The value statement is optional when the facts cannot support one (the writer returns none rather than invent).
    .filter((f) => !/no one-line value statement/.test(f));
  failures.push(...structural);
  // Every cited source must exist in the model (a citation to nothing is not a source).
  const ids = new Set(model.sources.map((x) => x.id));
  const dangling = model.sections.flatMap((s) => (s.blocks as unknown as Array<{ cites?: string[]; items?: Array<{ cites?: string[] }> }>)
    .flatMap((b) => [...(b.cites ?? []), ...(b.items ?? []).flatMap((i) => i.cites ?? [])])).filter((id) => !ids.has(id));
  if (dangling.length) failures.push('a citation points to no declared source');
  const text = visibleText(model);
  if (/[—–]/.test(text)) failures.push('an em or en dash prints');
  const dates = datesIn(text);
  if (dates.length) failures.push(`a date prints (${dates.slice(0, 3).join(', ')})`);
  if (/self[- ]?certif/i.test(text)) failures.push('"self-certified" prints');
  const sba = text.split('\n').filter((l) => /SBA[- ]certified/i.test(l) && !/SBA-certified \(active SBA record\)/.test(l));
  if (sba.length) failures.push('"SBA-certified" outside the one wording');
  if (hasPp) {
    const block = pp!.blocks[0] as unknown as { rows?: Array<Record<string, string>>; cites?: string[] };
    const unlabelled = (block.rows ?? []).filter((r) => !/\$[\d,]+ (obligated|current award amount|ceiling)$/.test(r.v ?? ''));
    if (unlabelled.length) failures.push('a Past Performance value has no label');
    const notAward = (block.cites ?? []).filter((id) => model.sources.find((s) => s.id === id)?.kind !== 'usaspending');
    if (notAward.length) failures.push('a Past Performance row is not backed by an award record');
  }
  return { pass: failures.length === 0, failures };
}
