/**
 * The user's own edited proposal sections — the source of truth for every later draft.
 *
 * Customer report (2026-12-12): on a supplies RFQ the user pasted corrected Technical text, then
 * drafted the remaining sections. The draft requests carried only the RFP text + compliance
 * matrix, never the user's edited sections, so the model invented unrelated scope
 * (cybersecurity, staffing) with wrong codes and IDs — and "Draft my proposal" overwrote the
 * edited Technical section itself.
 *
 * Pure and client-safe (no server imports): the panel uses `collectUserEditedSections` to build
 * the request body; the routes use `sanitizeUserSections`; the v2 prompt builder uses
 * `formatUserSectionsForPrompt`.
 */
import { RFP_SECTIONS, CAP_STATEMENT_SECTIONS, type SectionType } from './types';

export interface UserSection {
  sectionType: SectionType;
  label?: string;
  text: string;
}

/** Per-section and total caps so an enormous paste cannot blow the model's context. */
export const MAX_USER_SECTION_CHARS = 12000;
export const MAX_USER_SECTIONS_TOTAL_CHARS = 30000;

const KNOWN = new Set<string>([...RFP_SECTIONS, ...CAP_STATEMENT_SECTIONS]);

interface DraftLike { draft?: string; html?: string; userEdited?: boolean }

/** A section counts as user-edited once the user typed or pasted into it (or it came back from
 *  the editor's own save, which only exists after an edit). A fresh AI draft is not. */
export function isUserEdited(d: DraftLike | undefined): boolean {
  return !!d && !!d.draft?.trim() && (!!d.userEdited || !!d.html);
}

/** Client side: the user-edited sections to send with a draft request, in tab order, minus the
 *  section being (re)drafted. */
export function collectUserEditedSections(
  drafts: Partial<Record<SectionType, DraftLike | undefined>>,
  tabs: Array<{ id: SectionType; label: string }>,
  exclude?: SectionType,
): UserSection[] {
  const out: UserSection[] = [];
  for (const tab of tabs) {
    if (tab.id === exclude) continue;
    const d = drafts[tab.id];
    if (!isUserEdited(d)) continue;
    out.push({ sectionType: tab.id, label: tab.label, text: d!.draft!.trim().slice(0, MAX_USER_SECTION_CHARS) });
  }
  return out;
}

/** Server side: validate an untrusted `userSections` body field. Unknown section types, empty
 *  text and duplicates are dropped; text is capped per section and in total. */
export function sanitizeUserSections(raw: unknown): UserSection[] {
  if (!Array.isArray(raw)) return [];
  const out: UserSection[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const { sectionType, label, text } = r as Record<string, unknown>;
    if (typeof sectionType !== 'string' || !KNOWN.has(sectionType) || seen.has(sectionType)) continue;
    if (typeof text !== 'string' || !text.trim()) continue;
    const room = MAX_USER_SECTIONS_TOTAL_CHARS - total;
    if (room <= 0) break;
    const clipped = text.trim().slice(0, Math.min(MAX_USER_SECTION_CHARS, room));
    total += clipped.length;
    seen.add(sectionType);
    out.push({
      sectionType: sectionType as SectionType,
      label: typeof label === 'string' ? label.slice(0, 80) : undefined,
      text: clipped,
    });
  }
  return out;
}

/** Server side: the section IDs the user edited, with NO text budget. `sanitizeUserSections` caps
 *  the prompt text (30k total), so it drops later sections; "never redraft an edited section" must
 *  not depend on that cap, so the skip set is built from these IDs instead. */
export function sanitizeUserSectionIds(raw: unknown): SectionType[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<SectionType>();
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const { sectionType, text } = r as Record<string, unknown>;
    if (typeof sectionType !== 'string' || !KNOWN.has(sectionType)) continue;
    if (typeof text !== 'string' || !text.trim()) continue;
    seen.add(sectionType as SectionType);
  }
  return [...seen];
}

/** Prompt block: the user's edited sections as the PRIMARY context for this draft. The section
 *  being drafted is never included (it is the one being rewritten). Empty string when none. */
export function formatUserSectionsForPrompt(sections: UserSection[] | undefined, current: SectionType): string {
  const others = (sections || []).filter(s => s.sectionType !== current && s.text.trim());
  if (others.length === 0) return '';
  const body = others
    .map(s => `<<<USER_SECTION ${s.label || s.sectionType}\n${s.text.trim()}\nUSER_SECTION>>>`)
    .join('\n\n');
  return `### The bidder's own edited sections — PRIMARY SOURCE OF TRUTH
The user wrote or corrected the sections below. They are the authoritative description of what this bidder is offering for THIS solicitation: the items, scope, approach, part/item numbers, codes and identifiers. Write THIS section to be consistent with them:
- Build on what they say; do not contradict them, and do not introduce services, scope, codes, identifiers or numbers that are neither in them nor in the solicitation.
- Do not repeat or rewrite them — they stay exactly as the user wrote them.
${body}`;
}
