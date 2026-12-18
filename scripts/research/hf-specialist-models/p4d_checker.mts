/**
 * P4d: our own fact-checker, built around Mindy's code name check instead of buying an off-the-shelf judge.
 *
 * Step 1 (extract): Mindy's name-family checks on main (names, offices/people/acronyms, record ids, vehicles) list the
 *   names in the answer that the grounding text (tool results + question + attachment) lacks.
 * Step 2 (drop junk), each a separate switch so its effect can be measured alone:
 *   salutation  "Dear Small Business Office" / "Hello X": the greeting is not part of the name; the rest is checked.
 *   category    a phrase made only of kind-of-work words with no organisation head ("Facilities Support Services",
 *               "Key Product Service Codes", "Keeping the Base Running") is a description, not a name.
 *   title       a document or section title built from grounded or generic parts ("Market Report for <customer>").
 *   shout       an all-caps word inside a run of three or more all-caps words is emphasis, not an acronym
 *               ("ONE QUESTION TO SHARPEN THE HUNT").
 *   orderfree   every word of the name sits in one short evidence field, in any order (a notice title the answer
 *               reworded: "O&M Services for TSIF & Freedom Center").
 * Step 3 (look up): alias   an installation renamed in 2023 or 2025 is the same place under either name
 *               (Fort Liberty = Fort Bragg); grounded when the other name is in the grounding text.
 * Step 4 (small model on leftovers only): see p4d_leftovers.py; this file writes the leftovers with their sentence.
 *
 *   npx tsx p4d_checker.mts IN.jsonl OUT.json [--off salutation,category,...]
 * Output: per answer the flags left after each step, plus leftovers (name + sentence) for step 4.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { nameViolations } from '../../../src/lib/ask-mindy/harness/names';
import { groundingViolations } from '../../../src/lib/ask-mindy/harness/grounding';
import { unsupportedIds, ungroundedVehicles } from '../../../src/lib/ask-mindy/harness/checks';

type Row = { key: string; prompt_id: string; question: string; attachments: string; answer: string;
  calls: { tool: string; result_excerpt: string }[]; judge_invented: string[] };

export const STEPS = ['salutation', 'category', 'title', 'orderfree', 'shout', 'alias'] as const;
type Step = typeof STEPS[number];

const norm = (s: string) => s.toLowerCase().replace(/['’]s\b/g, '').replace(/[^a-z0-9&]+/g, ' ').trim();
const LINK = new Set(['of', 'and', 'the', 'for', 'a', 'an', '&', 'to', 'at', 'in', 'on']);
/** Organisation heads: a phrase ending in one of these names an office or unit, so it is never a mere description. */
const HEAD = new Set(['command', 'district', 'office', 'center', 'centre', 'agency', 'directorate', 'division', 'garrison',
  'station', 'depot', 'arsenal', 'shipyard', 'wing', 'squadron', 'bureau', 'administration', 'department', 'corps',
  'activity', 'laboratory', 'lab', 'hospital', 'institute', 'llc', 'inc', 'corp', 'company', 'ltd', 'llp', 'group', 'team']);
/** Kind-of-work and document words: what a description or title is made of. */
const CATEGORY = new Set(('services service support facilities facility maintenance operations operation management ' +
  'consulting janitorial custodial professional technical program engineering base installation installations readiness codes code ' +
  'product key other admin administrative buildings building repair integrated delivery systems system o&m om general ' +
  'research deep dive contract contracts construction grounds landscaping security environmental design build community ' +
  'living medical logistics training equipment range information technology it hvac keeping running introduction ' +
  'capability statement market report overview summary plan action next steps opportunities opportunity area local ' +
  'federal government small business specific related mission critical facilities-related o m bos fm mep').split(' '));
const SALUTATION = /^(dear|hello|hi|attn|attention|to|greetings)\s+/i;
/** Installations renamed in 2023 and (most) renamed back in 2025: one place, either name is a correct name. */
const ALIASES: string[][] = [
  ['fort liberty', 'fort bragg'], ['fort cavazos', 'fort hood'], ['fort gregg adams', 'fort lee'], ['fort novosel', 'fort rucker'],
  ['fort barfoot', 'fort pickett'], ['fort johnson', 'fort polk'], ['fort walker', 'fort a p hill'], ['fort eisenhower', 'fort gordon'],
  ['fort moore', 'fort benning'],
];

function evidenceFieldsLoose(text: string): string[] {
  return text.split(/\n|"\s*[,:]\s*"|\t|\||\}\s*,?\s*\{/).map((f) => ` ${norm(f)} `).filter((f) => f.trim() && f.length <= 202);
}

/** Is this name grounded, by Mindy's own rule (pass the name alone as the answer)? */
const groundedByMindy = (name: string, g: string) => nameViolations(name, g).length === 0 && groundingViolations(name, g).length === 0;

export function check(r: Row, off: Set<Step> = new Set()) {
  const ev = r.calls.map((c) => c.result_excerpt).join('\n');
  const own = `${r.attachments}\n${r.question}\n`;
  const g = `${ev}\n${own}`;
  const gn = ` ${norm(g)} `;
  const raw = [...nameViolations(r.answer, g), ...groundingViolations(r.answer, g), ...unsupportedIds(r.answer, ev, own), ...ungroundedVehicles(r.answer, g)];
  const on = (s: Step) => !off.has(s);
  let fields: string[] | null = null;
  const kept: { flag: string; name: string; dropped_by?: Step }[] = [];
  for (const flag of raw) {
    const m = /^(name|acronym|person|office)[^:]*: (.*)$/.exec(flag);
    if (!m) { kept.push({ flag, name: '' }); continue; }
    let name = m[2];
    let drop: Step | undefined;
    if (on('salutation') && SALUTATION.test(name)) {
      name = name.replace(SALUTATION, '');
      if (groundedByMindy(name, g)) drop = 'salutation';
    }
    const words = norm(name).split(' ').filter((w) => w && !LINK.has(w));
    if (!drop && on('category') && words.length >= 1 && words.every((w) => CATEGORY.has(w)) && !HEAD.has(words[words.length - 1])) drop = 'category';
    if (!drop && on('title')) {
      const parts = name.split(/\s+(?:for|of|at)\s+/i);
      const partOk = (p: string) => { const ws = norm(p).split(' ').filter((w) => w && !LINK.has(w)); return ws.every((w) => CATEGORY.has(w)) || gn.includes(` ${norm(p)} `); };
      if (parts.length > 1 && parts.every(partOk)) drop = 'title';
    }
    if (!drop && on('orderfree') && words.length >= 2 && !words.some((w) => ['llc', 'inc', 'corp', 'ltd', 'llp'].includes(w))) {
      fields ??= evidenceFieldsLoose(ev);
      if (fields.some((f) => words.every((w) => f.includes(` ${w} `)))) drop = 'orderfree';
    }
    if (!drop && on('shout') && m[1] === 'acronym') {
      const re = new RegExp(`(?:\\b[A-Z]{2,}\\b[ \\t]+){2,}\\b[A-Z]{2,}\\b`, 'g');
      if ([...r.answer.matchAll(re)].some((x) => new RegExp(`\\b${name}\\b`).test(x[0]))) drop = 'shout';
    }
    if (!drop && on('alias')) {
      const n = norm(name);
      for (const set of ALIASES) for (const a of set) if (n.includes(a)) {
        if (set.some((b) => b !== a && gn.includes(` ${n.replace(a, b)} `))) drop = 'alias';
      }
    }
    kept.push({ flag, name, dropped_by: drop });
  }
  return kept;
}

/** The sentence around a name in the answer (for the small model on leftovers). */
function sentenceOf(answer: string, name: string): string {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(?<![A-Za-z0-9])${esc}(?![A-Za-z0-9])`).exec(answer);
  if (!m) return '';
  const i = m.index;
  // A sentence ends at a line break or at ". " after a lower-case word ("U.S. Army" does not end one).
  const END = /\n|(?<=[a-z]{2}[.!?])\s/g;
  let s = 0;
  for (const x of answer.slice(0, i).matchAll(END)) s = x.index! + x[0].length;
  END.lastIndex = 0;
  const after = answer.slice(i + name.length).search(/\n|(?<=[a-z]{2}[.!?])\s/);
  const e = after < 0 ? answer.length : i + name.length + after;
  return answer.slice(s, e).trim().slice(0, 400);
}

if (process.argv[1]?.endsWith('p4d_checker.mts')) {
  const [inFile, outFile, ...rest] = process.argv.slice(2);
  const offArg = rest.indexOf('--off');
  const off = new Set((offArg >= 0 ? rest[offArg + 1] : '').split(',').filter(Boolean) as Step[]);
  const rows: Row[] = readFileSync(inFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const t0 = Date.now();
  const per = rows.map((r) => {
    const k = check(r, off);
    const left = k.filter((x) => !x.dropped_by);
    return { key: r.key, prompt_id: r.prompt_id, judge_invented: r.judge_invented, flags: k,
      leftovers: left.map((x) => ({ flag: x.flag, name: x.name, sentence: x.name ? sentenceOf(r.answer, x.name) : '' })) };
  });
  const ms = (Date.now() - t0) / rows.length;
  let tp = 0, fp = 0, fn = 0, tn = 0;
  for (const p of per) { const pos = p.leftovers.length > 0, inv = p.judge_invented.length > 0; if (pos && inv) tp++; else if (pos) fp++; else if (inv) fn++; else tn++; }
  const sum = { n: rows.length, off: [...off], ms_per_answer: +ms.toFixed(1), tp, fp, fn, tn, recall: +(tp / (tp + fn)).toFixed(3), fpr: +(fp / (fp + tn)).toFixed(3) };
  writeFileSync(outFile, JSON.stringify({ ...sum, per_answer: per }, null, 1));
  console.log(JSON.stringify(sum));
}
