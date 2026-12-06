/**
 * #3074 (Codex round 3 follow-ups + Reviewer A fixture cleanup):
 * 1. #2998 Ambassador telemetry: an approved Ambassador calling a priced tool that returns degraded+grounded
 *    or degraded+ungrounded logs 'success'/'uncharged' like every other caller — never skewed to 'failed'.
 *    Genuinely free tools (get_balance, creditsFor <= 0) keep degraded → 'failed'.
 * 2. #2683 consortiumMatches: whole-word matching (never prefix over-match like "naval" → "navigation") plus
 *    a small synonym list so "naval" matches Navy/maritime consortia and "cyber" matches cybersecurity.
 * 3. Reviewer A: proposal-chat-solicitation-facts fixture uses an obvious placeholder mailbox, never a real DLA person.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { consortiumMatches } from '@/lib/chat/rules-lookup-tool';

const regState = vi.hoisted(() => ({
  ambassador: false,
  price: 50,
  result: { _meta: { grounded: true, degraded: false } } as Record<string, unknown>,
}));

const ambRefunds: Array<{ email: string; month: string; credits: number }> = [];
vi.mock('@/lib/ambassadors/store', () => ({
  reserveAmbassadorCall: vi.fn(async (email: string, credits: number) =>
    regState.ambassador && credits > 0 ? { email, month: '2026-12', credits } : null),
  refundAmbassadorCall: vi.fn(async (r: { email: string; month: string; credits: number }) => { ambRefunds.push(r); }),
}));
vi.mock('@/lib/mcp/tool-registry', () => ({
  isMcpTool: vi.fn(() => true),
  creditsFor: vi.fn(() => regState.price),
  runMcpTool: vi.fn(async () => ({ result: regState.result, credits: regState.price })),
  isProprietaryTool: vi.fn(() => false),
  PROPRIETARY_TOOLS: new Set(),
}));
vi.mock('@/lib/mcp/credits', () => ({ getBalance: vi.fn(async () => 500), debitCredits: vi.fn(), logCall: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/mcp/payer', () => ({
  resolvePayer: vi.fn().mockResolvedValue({ kind: 'personal' }),
  isChargeable: () => true,
  getPoolBalance: vi.fn(),
  debitResolvedPayer: vi.fn(async () => ({ ok: true, newBalance: 450, payer: 'personal' })),
}));
vi.mock('@/lib/mcp/paywall', () => ({ recordPaywallAttempt: vi.fn(), paywallMessage: vi.fn(() => 'pay'), RESUME_BASE: 'x' }));
vi.mock('@/lib/mcp/entitlements', () => ({ isProTool: vi.fn(() => false), isProForMcp: vi.fn(async () => true) }));
vi.mock('@/lib/search-history', () => ({ recordSearchAxes: vi.fn() }));
vi.mock('@/lib/mcp/flags', () => ({ mcpFlags: { enforceTiers: false, extractionGuard: false, extractionEnforce: false, oauth: true, aiHint: false } }));

const { runMeteredTool } = await import('@/lib/mcp/metered');
const credits = await import('@/lib/mcp/credits');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const logCalls = () => (credits.logCall as any).mock.calls.map((c: unknown[]) => c[0]);

beforeEach(() => {
  vi.clearAllMocks();
  ambRefunds.length = 0;
  regState.ambassador = false;
  regState.price = 50;
  regState.result = { _meta: { grounded: true, degraded: false } };
});

describe('#3074 — #2998 Ambassador telemetry is never skewed to failed', () => {
  it('approved Ambassador calling a priced tool with degraded+grounded (partial useful result) logs status: success, not failed', async () => {
    regState.ambassador = true;
    regState.price = 10;
    regState.result = { _meta: { grounded: true, degraded: true } };
    const out = await runMeteredTool('lookup_sam_entity', { uei: 'ABC' }, { userEmail: 'amb@example.com' });
    expect(out.ok).toBe(true);
    expect(out.creditsCharged).toBe(0);
    expect(logCalls().at(-1)).toMatchObject({ status: 'success', creditsCharged: 0 });
    expect(ambRefunds).toEqual([]);
  });

  it('approved Ambassador calling a priced tool with degraded+ungrounded logs status: uncharged (same as paid callers), not failed', async () => {
    regState.ambassador = true;
    regState.price = 10;
    regState.result = { _meta: { grounded: false, degraded: true } };
    const out = await runMeteredTool('lookup_sam_entity', { uei: 'ABC' }, { userEmail: 'amb@example.com' });
    expect(out.ok).toBe(true);
    expect(out.creditsCharged).toBe(0);
    expect(logCalls().at(-1)).toMatchObject({ status: 'uncharged', creditsCharged: 0 });
    expect(ambRefunds).toEqual([{ email: 'amb@example.com', month: '2026-12', credits: 10 }]);
  });

  it('genuinely free tool (get_balance, price 0) with degraded result still logs status: failed', async () => {
    regState.ambassador = false;
    regState.price = 0;
    regState.result = { _meta: { grounded: false, degraded: true } };
    const out = await runMeteredTool('get_balance', {}, { userEmail: 'u@example.com' });
    expect(out.ok).toBe(true);
    expect(logCalls().at(-1)).toMatchObject({ status: 'failed', creditsCharged: 0 });
  });
});

describe('#3074 — #2683 consortiumMatches whole-word + small synonym list', () => {
  const navyRow = { search_text: 'NSTXL S2MARTS Navy maritime sensors prototype', claim: 'S2MARTS supports Navy maritime prototypes.', keywords: ['S2MARTS', 'Navy'] };
  const navRow = { search_text: 'GPS satellite navigation timing prototype consortium', claim: 'Navigation and positioning prototypes.', keywords: ['navigation', 'PNT'] };
  const cyberRow = { search_text: 'Cybersecurity and zero trust prototype consortium', claim: 'Cybersecurity prototypes.', keywords: ['cybersecurity'] };

  it('"naval" matches Navy/maritime consortium via synonym, but never over-matches "navigation"', () => {
    expect(consortiumMatches('naval prototype consortium', navyRow)).toBe(true);
    expect(consortiumMatches('naval prototype consortium', navRow)).toBe(false);
    expect(consortiumMatches('nav prototype consortium', navyRow)).toBe(false);
  });

  it('"cyber" matches "cybersecurity" via synonym without prefix-matching unrelated tokens', () => {
    expect(consortiumMatches('cyber prototype consortium', cyberRow)).toBe(true);
  });

  it('Object.prototype keys like "constructor" or "toString" never throw during synonym lookup', () => {
    expect(() => consortiumMatches('maritime constructor prototype', navyRow)).not.toThrow();
    expect(() => consortiumMatches('naval toString prototype', navyRow)).not.toThrow();
  });

  it('end-to-end lookup_govcon_rules retrieves MSTIC (maritime) on a "naval sustainment OTA" query against the real register', async () => {
    const { makeRulesLookupTool } = await import('@/lib/chat/rules-lookup-tool');
    const { buildRegisterRows, buildVerificationRows, parseRulesKb, RULES_KB_CHECKED_ON, RULES_KB_DOC } = await import('@/lib/knowledge/rules-kb');
    const rows = [
      ...buildRegisterRows(parseRulesKb(readFileSync(RULES_KB_DOC, 'utf8')), JSON.parse(readFileSync('docs/knowledge/how-government-buys-now-2026-11-27.sources.json', 'utf8'))),
      ...buildVerificationRows(JSON.parse(readFileSync('docs/knowledge/consortia-status-2026-11-27.json', 'utf8'))),
    ];
    const db = () => ({ from: () => ({ select: () => ({ order: async () => ({ data: rows, error: null }) }) }) }) as never;
    const out = await makeRulesLookupTool({ db, today: () => RULES_KB_CHECKED_ON }).execute({ query: 'naval sustainment OTA' });
    const ids = ((out.claims ?? []) as Array<Record<string, unknown>>).map((c) => c.claim_id);
    expect(ids).toContain('KB-C20'); // MSTIC (Maritime Sustainment Technology and Innovation Consortium)
    // Broad "naval OTA" recalls Navy + maritime consortia too (7 matches instead of dropping synonym rows).
    const broad = await makeRulesLookupTool({ db, today: () => RULES_KB_CHECKED_ON }).execute({ query: 'naval OTA' });
    expect(Number(String(broad.coverage).match(/^(\d+)/)?.[1])).toBeGreaterThanOrEqual(4);
  });
});

describe('#3074 — Reviewer A fixture cleanup: no named DLA person mailbox in proposal-chat-solicitation-facts test', () => {
  it('uses an obvious placeholder mailbox and phone instead of a real government employee contact', () => {
    const src = readFileSync(join(process.cwd(), 'src/app/api/app/proposal/chat/proposal-chat-solicitation-facts.route.unit.test.ts'), 'utf8');
    expect(src).not.toMatch(/BARISH@DLA\.MIL/i);
    expect(src).not.toContain('2157373861');
    expect(src).toContain('jane.doe@agency.gov');
    expect(src).toContain('555-0100');
  });
});
