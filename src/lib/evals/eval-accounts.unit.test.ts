import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEvalAccounts, loadEvalAccounts } from './eval-accounts';

describe('eval accounts (internal or support-test only)', () => {
  it('accepts internal addresses and marked support-test addresses; ignores comments and blanks', () => {
    expect(parseEvalAccounts('# weekly eval\nTeam.One@GovConGiants.com\n\nqa-bot@example.test # support-test\n')).toEqual([
      'team.one@govcongiants.com',
      'qa-bot@example.test',
    ]);
  });

  it('refuses the whole list when any line is neither internal nor marked, without echoing the address', () => {
    let msg = '';
    try { parseEvalAccounts('team.one@govcongiants.com\nsomeone@customer-co.com\n'); } catch (e) { msg = (e as Error).message; }
    expect(msg).toMatch(/1 line\(s\) .* refusing to run/);
    expect(msg).not.toMatch(/customer-co/);
    // A look-alike domain is not internal.
    expect(() => parseEvalAccounts('x@govcongiants.com.evil.io')).toThrow(/refusing/);
  });

  it('a missing or empty file is an error, never an empty run', () => {
    const dir = mkdtempSync(join(tmpdir(), 'eval-accounts-'));
    try {
      expect(() => loadEvalAccounts('weekly', join(dir, 'missing.txt'))).toThrow(/no eval account list/);
      writeFileSync(join(dir, 'empty.txt'), '# nothing yet\n');
      expect(() => loadEvalAccounts('weekly', join(dir, 'empty.txt'))).toThrow(/is empty/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
