/**
 * PR B of the in-app ConfirmDialog adoption (Agent 4, 2026-11-29): Pipeline, Contacts, Team, the account
 * team section, the Credits console and the proposal editor ask in-page, with the destructive action named
 * and the safe button focused (danger).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const read = (f: string) => readFileSync(join(root, f), 'utf8');
const native = (src: string) => src.split('\n').filter((l) => /(^|[^.\w_])(window\.)?(confirm|alert|prompt)\(/.test(l) && !/^\s*(\/\/|\*)/.test(l));

const CASES: Array<[file: string, expected: string[]]> = [
  ['src/components/app/panels/PipelinePanel.tsx', ["title: 'Remove this opportunity from your pipeline?', confirmLabel: 'Remove', cancelLabel: 'Keep it', danger: true"]],
  ['src/components/app/panels/ContactsPanel.tsx', ["title: 'Remove this partner?', confirmLabel: 'Remove', cancelLabel: 'Keep it', danger: true"]],
  ['src/components/app/panels/TeamPanel.tsx', ["title: isInvite ? 'Revoke this invite?' : 'Remove this member?'", "confirmLabel: isInvite ? 'Revoke invite' : 'Remove'", 'message: member.user_email']],
  ['src/components/account/team-section.tsx', ["title: `Remove ${who} from this team?`", "confirmLabel: 'Remove', cancelLabel: 'Keep', danger: true"]],
  ['src/components/account/CreditsConsole.tsx', ["title: 'Revoke this key?'", "confirmLabel: 'Revoke key', cancelLabel: 'Keep key', danger: true", "title: 'Disconnect this CRM?'", "confirmLabel: 'Disconnect', cancelLabel: 'Stay connected', danger: true"]],
  ['src/components/app/proposal/ProposalEditor.tsx', ["confirmLabel: 'Replace with new draft', cancelLabel: 'Keep my text', danger: true"]],
];

describe.each(CASES)('%s', (file, expected) => {
  const src = read(file);
  it('uses the in-app dialog and no browser pop-up', () => {
    expect(src).toContain("import { confirmDialog } from '@/components/app/ConfirmDialog';");
    expect(native(src)).toEqual([]);
    expect(src).toMatch(/await confirmDialog\(/);
  });
  it('names the action and starts on the safe button', () => {
    for (const e of expected) expect(src).toContain(e);
  });
});
