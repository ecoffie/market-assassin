/**
 * PR C of the in-app ConfirmDialog adoption (Agent 4, 2026-11-29): the briefings pipeline (bd-assist) and the
 * planner phase page ask in-page; destructive actions start on the safe button; errors are notices.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8');
const native = (src: string) => src.split('\n').filter((l) => /(^|[^.\w_])(window\.)?(confirm|alert|prompt)\(/.test(l) && !/^\s*(\/\/|\*)/.test(l));

const CASES: Array<[file: string, expected: string[]]> = [
  ['src/components/bd-assist/CommentsSection.tsx', ["title: 'Delete this comment?', confirmLabel: 'Delete', cancelLabel: 'Keep it', danger: true"]],
  ['src/components/bd-assist/ContactsPanel.tsx', ["title: 'Delete this contact?', confirmLabel: 'Delete', cancelLabel: 'Keep it', danger: true"]],
  ['src/components/bd-assist/PipelineCard.tsx', ["title: 'Remove this pursuit from your list?', confirmLabel: 'Remove', cancelLabel: 'Keep it', danger: true }).then((ok) => { if (ok) onDelete(item.id); })"]],
  ['src/components/bd-assist/PipelineBoard.tsx', ["title: 'Couldn’t move this pursuit'", "title: 'Couldn’t remove this pursuit'"]],
  ['src/app/planner/phase/[phaseId]/page.tsx', ["title: 'Delete this custom task?', confirmLabel: 'Delete', cancelLabel: 'Keep it', danger: true", "title: 'Couldn’t add the task'", "title: 'Couldn’t delete the task'", "title: 'That bulk action didn’t finish'", "title: 'Couldn’t export the PDF'"]],
];

describe.each(CASES)('%s', (file, expected) => {
  const src = read(file);
  it('imports the in-app dialog and has no browser pop-up left', () => {
    expect(src).toContain("from '@/components/app/ConfirmDialog';");
    expect(native(src)).toEqual([]);
  });
  it('names the action / the failure', () => {
    for (const e of expected) expect(src).toContain(e);
  });
});
