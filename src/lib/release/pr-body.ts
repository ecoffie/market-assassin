/**
 * Reading a pull request body for the hard merge gates (docs/agents/release-trains.md, "Hard gates"). Pure string work:
 * sections by heading, `Head:` stamps, fenced command/output runs. Fenced code is never read as prose or as a heading,
 * and HTML comments (the template's placeholders, the PR tool's markers) are removed first, so an instruction left in
 * a comment can never stand in for content.
 */

export interface BodySection {
  /** The heading text, with markdown emphasis and backticks removed. */
  title: string;
  level: number;
  /** Everything under the heading up to the next heading of the same or a higher level, subheadings included. */
  text: string;
  /** Line indexes (in the comment-stripped body) of the heading and of the first line after the section. */
  start: number;
  end: number;
}

export function stripHtmlComments(body: string): string {
  return body.replace(/<!--[\s\S]*?-->/g, '');
}

interface Fence { ch: string; len: number }

/** CommonMark fence tracking, one line at a time. Returns the fence state AFTER the line and whether the line is code. */
function stepFence(fence: Fence | null, line: string): { fence: Fence | null; code: boolean } {
  const m = line.match(/^[ \t]{0,3}(`{3,}|~{3,})(.*)$/);
  if (fence) {
    if (m && m[1]![0] === fence.ch && m[1]!.length >= fence.len && m[2]!.trim() === '') return { fence: null, code: true };
    return { fence, code: true };
  }
  if (m && !(m[1]![0] === '`' && m[2]!.includes('`'))) return { fence: { ch: m[1]![0]!, len: m[1]!.length }, code: true };
  return { fence: null, code: false };
}

/** The body's lines outside fenced code (prose), each with its original line number. */
export function proseLines(text: string): Array<{ no: number; line: string }> {
  const out: Array<{ no: number; line: string }> = [];
  let fence: Fence | null = null;
  text.replace(/\r\n?/g, '\n').split('\n').forEach((line, i) => {
    const step = stepFence(fence, line);
    fence = step.fence;
    if (!step.code) out.push({ no: i + 1, line });
  });
  return out;
}

const plainTitle = (t: string): string => t.replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim();

export function parseSections(body: string): BodySection[] {
  const lines = stripHtmlComments(body).replace(/\r\n?/g, '\n').split('\n');
  const heads: Array<{ at: number; level: number; title: string }> = [];
  let fence: Fence | null = null;
  lines.forEach((line, i) => {
    const step = stepFence(fence, line);
    fence = step.fence;
    if (step.code) return;
    const h = line.match(/^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/);
    if (h) heads.push({ at: i, level: h[1]!.length, title: plainTitle(h[2]!) });
  });
  return heads.map((h, idx) => {
    const next = heads.slice(idx + 1).find((n) => n.level <= h.level);
    return { title: h.title, level: h.level, text: lines.slice(h.at + 1, next ? next.at : lines.length).join('\n'), start: h.at, end: next ? next.at : lines.length };
  });
}

/** The body (HTML comments removed) without the sections titled `name`: their text is generated output, not the author's claims. */
export function withoutSections(body: string, name: string): string {
  const lines = stripHtmlComments(body).replace(/\r\n?/g, '\n').split('\n');
  const drop = new Set<number>();
  for (const s of sectionsNamed(body, name)) for (let i = s.start; i < s.end; i++) drop.add(i);
  return lines.filter((_, i) => !drop.has(i)).join('\n');
}

/** Sections whose title is `name` (case-insensitive), optionally followed by a parenthetical or a dash note. */
export function sectionsNamed(body: string, name: string): BodySection[] {
  const re = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s*[(:—–-].*)?$`, 'i');
  return parseSections(body).filter((s) => re.test(s.title));
}

export const FULL_SHA = /^[0-9a-f]{40}$/i;

/**
 * `Head: <40-hex>` stamps in prose (a stamp inside a fence is output, not a claim about it). Also reports every
 * `Head:` line whose value is not a full sha, so a hand-typed short sha or a placeholder is named, not skipped.
 */
export function findStamps(text: string): { shas: string[]; malformed: string[] } {
  const shas: string[] = [];
  const malformed: string[] = [];
  for (const { line } of proseLines(text)) {
    const m = line.match(/^\s*(?:[-*]\s+)?\**(?:head(?:\s+sha)?|head commit)\**\s*[:=]\s*(.*)$/i);
    if (!m) continue;
    const value = m[1]!.replace(/[*`]/g, '').trim();
    const sha = value.match(/^([0-9a-f]{40})(?![0-9a-f])/i);
    if (sha) shas.push(sha[1]!.toLowerCase());
    else malformed.push(value.slice(0, 60) || '(empty)');
  }
  return { shas, malformed };
}

export interface FencedBlock { info: string; lines: string[] }

export function fencedBlocks(text: string): FencedBlock[] {
  const out: FencedBlock[] = [];
  let fence: Fence | null = null;
  let cur: FencedBlock | null = null;
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const step = stepFence(fence, line);
    if (!fence && step.fence) { cur = { info: line.replace(/^[ \t]{0,3}[`~]{3,}/, '').trim(), lines: [] }; fence = step.fence; continue; }
    if (fence && !step.fence) { if (cur) out.push(cur); cur = null; fence = null; continue; }
    if (fence && cur) cur.lines.push(line);
  }
  if (cur) out.push(cur);
  return out;
}
