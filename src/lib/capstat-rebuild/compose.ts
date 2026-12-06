/**
 * Capability Statement Rebuild v1: everything between the fact sheet and the saved file, PURE.
 *
 *   selectAwards       which award rows become facts (fit to target agency, then the firm's codes, then recency, then size)
 *   writerPrompt       the LLM brief: the fact sheet by id; prose only, every sentence cites ids, JSON out
 *   parseWriterOutput  the LLM's JSON → CitedSentence[] per field (anything malformed is dropped, never repaired)
 *   composeDocModel    the one-page capability_statement DocModel. Past Performance, Company Data and Point of
 *                      Contact are DETERMINISTIC from facts; only the value statement, competencies and differentiators
 *                      are the writer's validated sentences.
 *   rebuildNotes       the in-app card / "Download rebuild notes" content (kept, dropped and why, sources, limits).
 */
import { DOC_SCHEMA, type DocModel, type DocSource, type BulletItem } from '@/lib/documents/model';
import { CAPABILITY_STATEMENT_KIND } from '@/lib/documents/capability-statement';
import { awardContractNumber, awardValue, type AwardInput, type Fact, type FactSheet, type SamInput } from './facts';
import { historyLine, validateSentences, type CitedSentence, type DroppedSentence } from './validate';
import { agenciesIn } from './validate';

export const LIMITS = { competencies: 8, pastPerformance: 4, differentiators: 5, awardFacts: 10 } as const;

export const WONT_DO = [
  "It doesn't verify SBA certifications: a SAM listing reads \"Listed in SAM as <type>; SBA certification not confirmed here\".",
  "It doesn't invent or estimate past performance, values or customers.",
  'It marks thin award history as thin.',
  "It doesn't claim eligibility or set-aside fit.",
  "It doesn't predict wins.",
] as const;
export const NOT_TAILORED = 'No target agency was given, so the differentiators describe the firm\'s own record and are not tailored to a buyer.';

// ---------- award selection ----------

export function selectAwards(awards: AwardInput[], sam: SamInput, targetAgency?: string | null, limit: number = LIMITS.awardFacts): AwardInput[] {
  const target = targetAgency ? agenciesIn(targetAgency) : new Set<string>();
  const targetText = (targetAgency || '').toLowerCase().trim();
  const codes = new Set([...(sam.naics ?? []).map((n) => n.code), ...(sam.psc ?? []).map((p) => p.code)]);
  const score = (a: AwardInput) => {
    const agencyText = `${a.agency ?? ''} ${a.subAgency ?? ''}`;
    const agencyHit = targetText && (agenciesIn(agencyText).size && [...agenciesIn(agencyText)].some((k) => target.has(k)) || agencyText.toLowerCase().includes(targetText)) ? 1 : 0;
    const codeHit = (a.naics && codes.has(a.naics)) || (a.psc && codes.has(a.psc)) ? 1 : 0;
    return { agencyHit, codeHit, end: a.end ?? '', value: awardValue(a)?.amount ?? 0 };
  };
  return awards
    .filter((a) => (awardValue(a)?.amount ?? 0) > 0) // a net-zero or de-obligated award is not past performance
    .map((a) => ({ a, s: score(a) }))
    .sort((x, y) => y.s.agencyHit - x.s.agencyHit || y.s.codeHit - x.s.codeHit || (y.s.end > x.s.end ? 1 : y.s.end < x.s.end ? -1 : 0) || y.s.value - x.s.value)
    .slice(0, limit)
    .map((x) => x.a);
}

// ---------- the writer (LLM) brief ----------

export interface WriterOutput {
  value_statement: CitedSentence[];
  competencies: CitedSentence[];
  differentiators: CitedSentence[];
}

export function writerPrompt(sheet: FactSheet, targetAgency?: string | null): { system: string; user: string } {
  const system = [
    'You write the prose of a one-page federal capability statement from a FACT SHEET. You never supply facts.',
    'Return JSON only: {"value_statement":[{"text":"...","cites":["fact.id"]}],"competencies":[...],"differentiators":[...]}.',
    'Rules for EVERY sentence:',
    '- cite the fact ids it uses in "cites"; a sentence with no citation is deleted;',
    '- every number, dollar amount, agency, NAICS/PSC code and contract number must appear in a cited fact, exactly as the fact states it;',
    '- an award dollar amount always carries its label from the fact ("obligated", "current award amount" or "ceiling");',
    '- never write "self-certified"; write "SBA-certified" only when citing a fact that says "SBA-certified (active SBA record)";',
    '- no dates, no years, no em dashes, no superlatives or filler ("world-class", "proven track record", "trusted partner", "cutting-edge");',
    '- plain English for a contracting officer; one short sentence per item.',
    `value_statement: 1 sentence: what the firm does, for whom, and its strongest proof. competencies: at most ${LIMITS.competencies}. differentiators: at most ${LIMITS.differentiators}${targetAgency ? `, each tied to ${targetAgency}'s buying facts or the firm's work with it` : ", from the firm's own record"}.`,
    'If the facts cannot support a field, return an empty array for it. A failing sentence is deleted, never fixed.',
  ].join('\n');
  const lines = sheet.facts.map((f) => `${f.id} [${f.source}]: ${f.text}`);
  const user = [`TARGET AGENCY: ${targetAgency || 'none given'}`, 'FACT SHEET:', ...lines].join('\n');
  return { system, user };
}

const asSentences = (v: unknown): CitedSentence[] => (Array.isArray(v) ? v : [])
  .filter((x): x is { text: unknown; cites: unknown } => !!x && typeof x === 'object')
  .map((x) => ({ text: typeof x.text === 'string' ? x.text.replace(/\s+/g, ' ').trim() : '', cites: Array.isArray(x.cites) ? x.cites.filter((c): c is string => typeof c === 'string') : [] }))
  .filter((x) => x.text.length > 0);

export function parseWriterOutput(raw: string): WriterOutput | null {
  try {
    const j = JSON.parse(String(raw).replace(/```json\n?|```\n?/g, '').trim());
    if (!j || typeof j !== 'object') return null;
    return { value_statement: asSentences(j.value_statement), competencies: asSentences(j.competencies), differentiators: asSentences(j.differentiators) };
  } catch {
    return null;
  }
}

export interface ValidatedWriter {
  value_statement: CitedSentence[];
  competencies: CitedSentence[];
  differentiators: CitedSentence[];
  dropped: Array<DroppedSentence & { field: keyof WriterOutput }>;
}

export function validateWriter(out: WriterOutput, sheet: FactSheet): ValidatedWriter {
  const dropped: ValidatedWriter['dropped'] = [];
  const run = (field: keyof WriterOutput, max: number) => {
    const r = validateSentences(out[field], sheet);
    dropped.push(...r.dropped.map((d) => ({ ...d, field })));
    return r.kept.slice(0, max);
  };
  return {
    value_statement: run('value_statement', 1),
    competencies: run('competencies', LIMITS.competencies),
    differentiators: run('differentiators', LIMITS.differentiators),
    dropped,
  };
}

// ---------- the document ----------

const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const SAM_SOURCE = 's-sam';
const UPLOAD_SOURCE = 's-upload';
const awardSourceId = (f: Fact) => `s-${f.id.replace(/[^A-Za-z0-9_-]/g, '-')}`;

/** Fact ids → document source ids (one source per award record; SAM and upload facts share one source each). */
function sourceFor(f: Fact): string {
  if (f.source === 'award') return awardSourceId(f);
  if (f.source === 'upload') return UPLOAD_SOURCE;
  return SAM_SOURCE; // sam_entity and agency_buying both come from the registry/warehouse tools
}

export interface ComposeInput {
  sheet: FactSheet;
  sam: SamInput;
  writer: ValidatedWriter;
  selectedAwards: AwardInput[];
  upload?: { documentId: string; fileName: string; poc?: { name?: string; title?: string; phone?: string; email?: string; website?: string } | null } | null;
}

export function composeDocModel(input: ComposeInput, today: string): DocModel {
  const { sheet, sam, writer } = input;
  const name = sam.legalName || 'Company';
  const sources: DocSource[] = [{ id: SAM_SOURCE, kind: 'tool', label: `SAM.gov entity registration: ${name}`, recordId: sam.uei }];
  if (input.upload) sources.push({ id: UPLOAD_SOURCE, kind: 'upload', label: input.upload.fileName, recordId: input.upload.documentId });
  const usedAwardFacts = sheet.facts.filter((f) => f.kind === 'award');
  for (const f of usedAwardFacts) sources.push({ id: awardSourceId(f), kind: 'usaspending', label: `USAspending award record ${f.contractNumbers?.[0] ?? f.recordId}`, ...(f.url ? { url: f.url } : {}), ...(f.recordId ? { recordId: f.recordId } : {}) });

  const cite = (s: CitedSentence) => [...new Set(s.cites.map((id) => sheet.byId.get(id)).filter((f): f is Fact => !!f).map(sourceFor))];
  const bullets = (xs: CitedSentence[]): BulletItem[] => xs.map((s) => ({ text: s.text, claim: 'fact', cites: cite(s) }));

  // Past Performance: real awards only, deterministic (Agency | Work | Value with its label).
  const ppAwards = input.selectedAwards.slice(0, LIMITS.pastPerformance);
  const ppRows = ppAwards.map((a) => {
    const v = awardValue(a)!;
    const num = awardContractNumber(a);
    return { a: a.subAgency || a.agency || 'Federal agency', w: [a.description, num].filter(Boolean).join(' · '), v: `${money(v.amount)} ${v.label}` };
  });
  const ppCites = ppAwards.map((a) => sheet.byId.get(`award.${a.awardId}`)).filter((f): f is Fact => !!f).map(awardSourceId);

  // Company Data: SAM only, one wording.
  const dataItems: BulletItem[] = [];
  const samFact = (kind: Fact['kind']) => sheet.facts.filter((f) => f.kind === kind && f.source === 'sam_entity');
  dataItems.push({ text: `UEI: ${sam.uei}`, claim: 'fact', cites: [SAM_SOURCE] });
  if (sam.cage) dataItems.push({ text: `CAGE: ${sam.cage}`, claim: 'fact', cites: [SAM_SOURCE] });
  const naics = samFact('naics').map((f) => f.codes![0]! + (f.codes![0] === sam.primaryNaics ? ' (primary)' : ''));
  if (naics.length) dataItems.push({ text: `NAICS: ${naics.join(', ')}`, claim: 'fact', cites: [SAM_SOURCE] });
  const psc = samFact('psc').map((f) => f.codes![0]!);
  if (psc.length) dataItems.push({ text: `PSC: ${psc.join(', ')}`, claim: 'fact', cites: [SAM_SOURCE] });
  // Company Data reads "Label: value": an SBA-certified line already does ("8(a): SBA-certified (active SBA record)"); a
  // SAM listing gets the label "Socioeconomic" in front of the one wording.
  for (const f of [...samFact('certification'), ...samFact('business_type')]) {
    dataItems.push({ text: /^Listed in SAM as /.test(f.text) ? `Socioeconomic: ${f.text}` : f.text, claim: 'fact', cites: [SAM_SOURCE] });
  }
  const vehicles = [...new Set(input.selectedAwards.map((a) => a.parentPiid).filter((p): p is string => !!p))];
  if (vehicles.length) dataItems.push({ text: `Contract vehicles held: ${vehicles.join(', ')}`, claim: 'fact', cites: ppCites.length ? ppCites : [SAM_SOURCE] });

  // Point of Contact: the upload first, else the SAM public POC.
  const pocItems: BulletItem[] = [];
  const up = input.upload?.poc;
  if (up && (up.name || up.email || up.phone)) {
    if (up.name) pocItems.push({ text: `Name: ${[up.name, up.title].filter(Boolean).join(', ')}`, claim: 'fact', cites: [UPLOAD_SOURCE] });
    if (up.phone) pocItems.push({ text: `Phone: ${up.phone}`, claim: 'fact', cites: [UPLOAD_SOURCE] });
    if (up.email) pocItems.push({ text: `Email: ${up.email}`, claim: 'fact', cites: [UPLOAD_SOURCE] });
    if (up.website) pocItems.push({ text: `Website: ${up.website}`, claim: 'fact', cites: [UPLOAD_SOURCE] });
  } else {
    const p = (sam.pocs ?? []).find((x) => x.name);
    if (p?.name) pocItems.push({ text: `Name: ${[p.name, p.title].filter(Boolean).join(', ')}`, claim: 'fact', cites: [SAM_SOURCE] });
    if (p?.phone) pocItems.push({ text: `Phone: ${p.phone}`, claim: 'fact', cites: [SAM_SOURCE] });
    if (p?.email) pocItems.push({ text: `Email: ${p.email}`, claim: 'fact', cites: [SAM_SOURCE] });
    if (sam.website) pocItems.push({ text: `Website: ${sam.website}`, claim: 'fact', cites: [SAM_SOURCE] });
  }

  const sections: DocModel['sections'] = [
    { id: 'sec-competencies', heading: 'Core Competencies', blocks: [{ type: 'bullets', id: 'b-comp', items: bullets(writer.competencies) }] },
    { id: 'sec-pp', heading: 'Past Performance', blocks: ppRows.length
      ? [{ type: 'table', id: 't-pp', claim: 'fact', cites: ppCites, columns: [{ key: 'a', label: 'Agency' }, { key: 'w', label: 'Work' }, { key: 'v', label: 'Value' }], rows: ppRows }]
      : [] },
    { id: 'sec-diff', heading: 'Differentiators', blocks: [{ type: 'bullets', id: 'b-diff', items: bullets(writer.differentiators) }] },
    { id: 'sec-data', heading: 'Company Data', blocks: [{ type: 'bullets', id: 'b-data', items: dataItems }] },
    { id: 'sec-poc', heading: 'Point of Contact', blocks: pocItems.length ? [{ type: 'bullets', id: 'b-poc', items: pocItems }] : [] },
  ];
  return {
    schema: DOC_SCHEMA,
    kind: CAPABILITY_STATEMENT_KIND,
    title: `${name} Capability Statement`,
    ...(writer.value_statement[0] ? { subtitle: writer.value_statement[0].text } : {}),
    date: today,
    sources,
    sections,
  } as DocModel;
}

// ---------- rebuild notes ----------

export interface RebuildNotes {
  history: string | null;
  tailored: boolean;
  kept: Array<{ field: keyof WriterOutput; text: string; sources: string[] }>;
  dropped: Array<{ field: keyof WriterOutput; text: string; reason: string; detail?: string }>;
  pastPerformance: Array<{ agency: string; work: string; value: string; source: string | null }>;
  facts: Array<{ id: string; text: string; source: string; url: string | null }>;
  before: string[] | null;
  wontDo: string[];
  certificationRecords: Array<{ text: string; sbaRecordExit?: string }>;
}

export function rebuildNotes(input: ComposeInput, targetAgency: string | null | undefined, before: string[] | null): RebuildNotes {
  const { sheet, writer } = input;
  const factSource = (id: string) => { const f = sheet.byId.get(id); return f ? `${f.source}${f.recordId ? `:${f.recordId}` : ''}` : id; };
  const kept = (['value_statement', 'competencies', 'differentiators'] as const).flatMap((field) => writer[field].map((s) => ({ field, text: s.text, sources: s.cites.map(factSource) })));
  return {
    history: historyLine(sheet.history),
    tailored: !!targetAgency,
    kept,
    dropped: writer.dropped.map((d) => ({ field: d.field, text: d.text, reason: d.reason, ...(d.detail ? { detail: d.detail } : {}) })),
    pastPerformance: input.selectedAwards.slice(0, LIMITS.pastPerformance).map((a) => {
      const v = awardValue(a)!;
      return { agency: a.subAgency || a.agency || '', work: a.description || '', value: `${money(v.amount)} ${v.label}`, source: sheet.byId.get(`award.${a.awardId}`)?.url ?? null };
    }),
    facts: sheet.facts.map((f) => ({ id: f.id, text: f.text, source: f.source, url: f.url ?? null })),
    before,
    wontDo: [...WONT_DO, ...(targetAgency ? [] : [NOT_TAILORED])],
    certificationRecords: sheet.facts.filter((f) => f.kind === 'certification').map((f) => ({ text: f.text, ...(f.meta?.sba_record_exit ? { sbaRecordExit: f.meta.sba_record_exit } : {}) })),
  };
}
