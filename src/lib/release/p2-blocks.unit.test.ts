import { describe, expect, it } from 'vitest';
import { DEFAULT_CODEX_LOGIN, evaluateMergeGate, hasBlockingPriority, openPriorityFindings, reviewerVerdictsOn, type MergeGateInput, type PullReview } from './merge-gate';

const HEAD = 'a'.repeat(40);
const HIGH_FILES = ['src/lib/release/merge-gate.ts'];
const LOW_FILES = ['docs/a.md'];

const gate = (over: Partial<MergeGateInput> = {}) => evaluateMergeGate({ files: LOW_FILES, headSha: HEAD, verify: 'success', reviews: [], codexLogin: DEFAULT_CODEX_LOGIN, ...over });
const comment = (text: string, over: Partial<PullReview> = {}): PullReview => ({ login: 'ecoffie', state: 'COMMENTED', commitId: null, submittedAt: '2024-12-01T01:00:00Z', userType: 'User', body: text, ...over });

const reviewerB = (verdict: string, findings: string, over: Partial<PullReview> = {}) =>
  comment(`**Reviewer B (Gemini 4 Neon) — ${verdict}** at \`${HEAD}\` ([agent run](https://cursor.com/agents/bc-1a551038))\n\n${findings}`, { login: 'cursor[bot]', userType: 'Bot', ...over });
const reviewerA = (verdict: string, findings: string, over: Partial<PullReview> = {}) =>
  comment(`## Reviewer A (Max, Grok) — ${verdict} @${HEAD}\n\n${findings}`, over);
const codexVerdict = (verdict: string, findings: string, over: Partial<PullReview> = {}): PullReview => ({
  login: DEFAULT_CODEX_LOGIN, state: 'COMMENTED', commitId: HEAD, submittedAt: '2024-12-01T01:00:00Z', userType: 'Bot', appSlug: 'chatgpt-codex-connector',
  body: `${findings}\n\nCodex verdict: ${verdict} ${HEAD}`, ...over,
});

const P2_FINDING = '### P2: the fallback returns an empty list when the lookup throws\n\n`src/lib/x.ts:42` turns a failure into "none".';

describe('no PASS WITH NITS over a P1 or P2 (Eric, 2026-12-22): style stays a nit, an open P1/P2 blocks', () => {
  describe('Reviewer B', () => {
    it('PASS WITH NITS that states an open P2 FAILS the gate at LOW (the verdict header does not save it)', () => {
      const r = gate({ reviews: [reviewerB('PASS WITH NITS', P2_FINDING)] });
      expect(r.pass).toBe(false);
      expect(r.summary).toMatch(/P1 or P2/);
    });

    it('PASS with an open P2 fails the same way', () => {
      expect(gate({ reviews: [reviewerB('PASS', P2_FINDING)] }).pass).toBe(false);
    });

    it('PASS WITH NITS whose findings are only P3 style nits passes', () => {
      const r = gate({ reviews: [reviewerB('PASS WITH NITS', '### P3: rename `x` to `count`\n\n### P3: a comment says "the the"')] });
      expect(r.pass).toBe(true);
    });

    it('counts and "none" lines are not findings: "0 P1, 0 P2, 3 non-blocking P3 nits", "P1/P2: None", "P2: fixed"', () => {
      for (const text of ['0 P1, 0 P2, 3 non-blocking P3 nits:', 'P1/P2: None', 'P2: none', 'P2 (fixed): the empty-list fallback', 'P2: resolved in 1234abc']) {
        expect(gate({ reviews: [reviewerB('PASS WITH NITS', text)] }).pass, text).toBe(true);
      }
    });

    it('a P2 in a code span or fence is quoted text, not a finding', () => {
      expect(gate({ reviews: [reviewerB('PASS', 'The gate treats `P2: x` as blocking.\n\n```\nP2: sample\n```')] }).pass).toBe(true);
    });

    it('a fresh clean PASS on the same head clears an earlier PASS WITH NITS that carried a P2', () => {
      const early = reviewerB('PASS WITH NITS', P2_FINDING, { submittedAt: '2024-12-01T01:00:00Z' });
      const later = reviewerB('PASS', '0 P1, 0 P2.', { submittedAt: '2024-12-01T02:00:00Z' });
      expect(gate({ reviews: [early, later] }).pass).toBe(true);
      expect(gate({ reviews: [early] }).pass).toBe(false);
    });
  });

  describe('Reviewer A', () => {
    it('PASS WITH NITS over a P2 fails; over a P3 passes', () => {
      expect(gate({ reviews: [reviewerA('PASS WITH NITS', P2_FINDING)] }).pass).toBe(false);
      expect(gate({ reviews: [reviewerA('PASS WITH NITS', '### P3: naming')] }).pass).toBe(true);
    });
  });

  describe('Codex', () => {
    it('"Codex verdict: PASS WITH NITS" over a P2 fails; over a P3 passes', () => {
      expect(gate({ reviews: [codexVerdict('PASS WITH NITS', P2_FINDING)] }).pass).toBe(false);
      expect(gate({ reviews: [codexVerdict('PASS WITH NITS', '### P3: naming')] }).pass).toBe(true);
    });

    it('reads Codex\'s badge form: ![P2 Badge](…) is an open P2', () => {
      const body = '**![P2 Badge](https://img.shields.io/badge/P2-yellow?style=flat) Keep the empty result distinct from a failure**\n\nThe catch returns [].';
      expect(openPriorityFindings(body)).toContain('P2');
      expect(gate({ reviews: [codexVerdict('PASS', body)] }).pass).toBe(false);
    });
  });

  describe('HIGH tier: two PASS verdicts do not outvote an open P2', () => {
    const clean = (over: Partial<PullReview> = {}) => reviewerA('PASS', '0 P1, 0 P2.', over);
    it('A passes, B says PASS WITH NITS over a P2: blocked', () => {
      const r = gate({ files: HIGH_FILES, reviews: [clean(), reviewerB('PASS WITH NITS', P2_FINDING)] });
      expect(r.tier).toBe('HIGH');
      expect(r.pass).toBe(false);
    });
    it('A passes, B says PASS WITH NITS over a P3: passes', () => {
      const r = gate({ files: HIGH_FILES, reviews: [clean(), reviewerB('PASS WITH NITS', '### P3: naming')] });
      expect(r.pass).toBe(true);
    });
  });

  describe('the parser', () => {
    it('reads a P2 field, a leading label and a markdown heading; never a count or a P3', () => {
      expect(openPriorityFindings('Severity: P2\nThe lookup is dropped.')).toContain('P2');
      expect(openPriorityFindings('- **P2** the catch swallows the error')).toContain('P2');
      expect(openPriorityFindings('### P1 — data loss')).toContain('P1');
      expect(openPriorityFindings('P3: naming\n3 P2s fixed\n0 P2\nP1/P2: —')).toEqual([]);
    });

    it('a finding whose prose starts with No / None of / Fixed / Closed is still open (Reviewer A on #3635)', () => {
      for (const text of [
        '- **P1:** No auth check on /api/admin',
        '- **P2:** no validation on headSha',
        '- P2: None of the checks run when body is empty',
        '- P2: Fixed buffer size truncates output',
        '- P2: Closed socket not retried',
        '- P1: Resolved sha is read from the wrong file',
        '### P2: No test for the empty case',
        '### P1: No auth check on admin endpoint',
        '- **P2:** Fixed window allows burst traffic',
        '- **P2:** Closed PR still receives comment',
        '- **P1:** 0 rows returned',
        '| P2 | src/a.ts:10 | the catch returns [] |',
      ]) expect(openPriorityFindings(text).length, text).toBe(1);
      expect(gate({ reviews: [reviewerB('PASS WITH NITS', '- **P2:** no validation on headSha')] }).pass).toBe(false);
    });

    it('empty values and closed recaps stay not-open, including a bare heading whose content is on the next line', () => {
      for (const text of ['P2: None.', 'P2: No P2 findings', '- **P1/P2:** none', 'P2: 0 findings', 'P2 (resolved)', 'P2: fixed.', 'P2: Fixed in abc1234', 'P2: resolved by commit 1234abcd', '### P2\n\nNone.', '### P1/P2 Findings\n- None', '| P2 | none |']) {
        expect(openPriorityFindings(text), text).toEqual([]);
      }
      expect(openPriorityFindings('### P2\n\nThe fallback returns an empty list.')).toEqual(['P2']);
    });

    it('reads a markdown table row that leads with the priority', () => {
      expect(openPriorityFindings('| P2 | src/lib/x.ts | the catch returns [] |')).toEqual(['P2']);
    });

    it('hasBlockingPriority still blocks any P0/P1 and now an open P2', () => {
      expect(hasBlockingPriority('P0: x')).toBe(true);
      expect(hasBlockingPriority('### P2: x')).toBe(true);
      expect(hasBlockingPriority('### P3: x')).toBe(false);
    });

    it('turns a parsed PASS with an open P2 into a FAIL verdict and records the priority', () => {
      const [v] = reviewerVerdictsOn([reviewerB('PASS WITH NITS', P2_FINDING)], HEAD).verdicts;
      expect(v).toMatchObject({ role: 'B', verdict: 'FAIL', priorities: ['P2'] });
    });
  });
});
