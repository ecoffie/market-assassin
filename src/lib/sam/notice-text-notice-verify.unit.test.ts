/**
 * Notice Verify for the notice-text classifier (docs/agents/principles.md, Proof): every quote the tools show as the
 * reason a notice is withdrawn or restricted must exist in the notice it came from. This runs the repo's Notice Verify
 * checker (src/lib/chat/eval/notice-verify.ts) over the frozen fixtures for the four regression notices; a quote the
 * checker calls invented fails here. No model is involved.
 */
import { describe, expect, it } from 'vitest';
import { checkAnswer, type FixtureFile } from '@/lib/chat/eval/notice-verify';
import { readNoticeText } from '@/lib/sam/notice-text-status';
import disa from '@/lib/chat/eval/notice-verify-fixtures/disa-dcma-sole-source-632776097a-2026-12.json';
import usace from '@/lib/chat/eval/notice-verify-fixtures/usace-canceled-w912ep27ra009-2026-12.json';
import usfs from '@/lib/chat/eval/notice-verify-fixtures/usfs-lmir-bpa-1240bg27q0004-2026-12.json';
import ussf from '@/lib/chat/eval/notice-verify-fixtures/ussf-invalid-fa251827rcnects-2026-12.json';

const cases: Array<{ fixture: FixtureFile; withdrawn: boolean; restricted: boolean }> = [
  { fixture: ussf as FixtureFile, withdrawn: true, restricted: false },
  { fixture: usace as FixtureFile, withdrawn: true, restricted: false },
  { fixture: usfs as FixtureFile, withdrawn: false, restricted: true },
  { fixture: disa as FixtureFile, withdrawn: false, restricted: true },
];

describe('notice text findings pass Notice Verify on the frozen regression notices', () => {
  for (const { fixture, withdrawn, restricted } of cases) {
    it(`${fixture.id}: the right verdict, and every quote is in the notice`, () => {
      const t = readNoticeText(fixture.notice_text, fixture.solicitation);
      expect(t.state).toBe('read');
      expect(t.withdrawn).toBe(withdrawn);
      expect(t.restricted).toBe(restricted);
      expect(t.findings.length).toBeGreaterThan(0);
      const answer = { requirements: t.findings.map((f) => ({ quote: f.quote, source: 'notice' })), missing: [] };
      expect(checkAnswer(fixture, answer).invented).toEqual([]);
    });
  }
});
