/**
 * Done-for-you test tools (admin only, /admin/done-for-you): shared helpers.
 *
 * Each tool turns a few customer inputs into a FINISHED document (a DocModel), assembled only from Mindy tool
 * output. A tool that fails is shown as "Not available", never as zero or an empty list. This module has no I/O:
 * the tool caller is injected, so every assembler is testable with canned tool results.
 */
import { DOC_SCHEMA, type DocModel, type DocSource } from '@/lib/documents/model';

export type ToolOutcome = { ok: true; result: Record<string, unknown> } | { ok: false; error: string };
/** Calls one Mindy tool. Never throws: a failure comes back as `{ ok: false }`. */
export type ToolCaller = (name: string, args: Record<string, unknown>) => Promise<ToolOutcome>;

export const NOT_AVAILABLE = 'Not available';

/**
 * Set-aside dropdown options for the done-for-you bid list. Values MUST be SET_GROUPS keys from
 * src/lib/opportunities/map-data.ts so setAsideFilterCodes() resolves every choice to real SAM codes.
 */
export const DFY_SET_ASIDE_OPTIONS = [
  { value: '', label: 'Any' },
  { value: 'SB', label: 'Small business' },
  { value: '8A', label: '8(a)' },
  { value: 'SDVOSB', label: 'SDVOSB' },
  { value: 'WOSB', label: 'WOSB' },
  { value: 'HZ', label: 'HUBZone' },
] as const;

export interface DfyResult {
  model: DocModel;
  /** Plain-English notes for the operator (what was thin or unavailable). Never printed in the document. */
  warnings: string[];
}

export type Obj = Record<string, unknown>;
export const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
export const arr = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') as Obj[] : []);
export const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
export const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** "2026-12-15T17:00:00Z" → "Dec 15, 2026". Uses the date part only, so a time zone never shifts the day. */
export function fmtDate(v: unknown): string | null {
  const s = str(v);
  const m = s?.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return s;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[Number(m[2]) - 1] ?? m[2]} ${Number(m[3])}, ${m[1]}`;
}

/**
 * Format a response deadline while preserving cutoff time and time zone whenever the source provides them
 * (Reviewer B on #2896). Date-only values — including SAM ingest's midnight-UTC storage representation
 * (`YYYY-MM-DDT00:00:00.000Z` / `+00:00`) — render as "Jul 10, 2029" without fabricating a cutoff time.
 * Non-midnight UTC timestamps and explicit non-UTC offset timestamps keep their exact wall-clock time
 * and zone without shifting across time zones (e.g. "Jul 10, 2029 at 8:30 AM UTC-04:00").
 */
export function fmtDeadline(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?(\.\d+)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?)?$/i);
  if (!m) return s;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const datePart = `${months[Number(m[2]) - 1] ?? m[2]} ${Number(m[3])}, ${m[1]}`;
  if (m[4] === undefined || m[5] === undefined) return datePart;
  const hour24 = Number(m[4]);
  const minute = m[5];
  const fracZero = !m[7] || /^\.0+$/.test(m[7]);
  const rawZone = m[8]?.toUpperCase();
  const isUtcZone = rawZone === 'Z' || rawZone === '+00' || rawZone === '+0000' || rawZone === '+00:00' || rawZone === '-00' || rawZone === '-0000' || rawZone === '-00:00';
  if (isUtcZone && hour24 === 0 && minute === '00' && (!m[6] || m[6] === '00') && fracZero) {
    return datePart;
  }
  const sec = m[6] && m[6] !== '00' ? `:${m[6]}` : '';
  const suffix = hour24 >= 12 ? 'PM' : 'AM';
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  const timePart = `${hour12}:${minute}${sec} ${suffix}`;
  if (!rawZone) return `${datePart} at ${timePart} (time zone not specified)`;
  if (isUtcZone) {
    return `${datePart} at ${timePart} UTC`;
  }
  const zm = rawZone.match(/^([+-])(\d{2}):?(\d{2})?$/);
  const zoneLabel = zm ? `UTC${zm[1]}${zm[2]}:${zm[3] ?? '00'}` : rawZone;
  return `${datePart} at ${timePart} ${zoneLabel}`;
}

/** A dollar amount, or null when the source did not report one (never "$0" for unknown). */
export function fmtUsd(v: unknown): string | null {
  const n = num(v);
  if (n === null || n <= 0) return null;
  if (n >= 1e9) return `$${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${Math.round(n / 1e3)}K`;
  return `$${Math.round(n)}`;
}

/** Inline-markup characters in source text would render as bold/italic; keep the words, drop the markers. */
export const plain = (s: string): string => s.replace(/[*_]+/g, ' ').replace(/\s+/g, ' ').trim();

export const today = (): string => new Date().toISOString().slice(0, 10);

export function toolSource(id: string, tool: string, label: string): DocSource {
  return { id, label: `Mindy ${tool}: ${label}`, kind: 'tool', retrievedAt: today() };
}

export function baseModel(title: string, subtitle: string, sources: DocSource[]): DocModel {
  return { schema: DOC_SCHEMA, kind: 'report', title, subtitle, date: today(), sources, sections: [], meta: { generatedBy: 'Mindy done-for-you (internal test)' } };
}

/** Plain-text copy of a document (for the Copy button): headings, paragraphs, bullets and tables, no markup. */
export function docToText(model: DocModel): string {
  const out: string[] = [model.title];
  if (model.subtitle) out.push(model.subtitle);
  for (const sec of model.sections) {
    out.push('', `${(sec.level ?? 1) === 1 ? '## ' : '### '}${sec.heading}`);
    for (const b of sec.blocks) {
      if (b.type === 'paragraph' || b.type === 'callout') out.push(b.text);
      else if (b.type === 'bullets') b.items.forEach((it, i) => out.push(`${b.ordered ? `${i + 1}.` : b.style === 'checklist' ? '[ ]' : '-'} ${it.text}`));
      else if (b.type === 'table') {
        if (b.caption) out.push(b.caption);
        out.push(b.columns.map((c) => c.label).join(' | '));
        for (const r of b.rows) out.push(b.columns.map((c) => (r[c.key] === null || r[c.key] === undefined ? NOT_AVAILABLE : String(r[c.key]))).join(' | '));
      }
    }
  }
  const linked = model.sources.filter((s) => s.url);
  if (linked.length) out.push('', '## Links', ...linked.map((s) => `- ${s.label}: ${s.url}`));
  return out.join('\n').replace(/\*\*/g, '');
}
