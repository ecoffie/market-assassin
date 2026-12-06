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

vi.mock('@/lib/ambassadors/store', () => ({ isApprovedAmbassador: vi.fn(async () => regState.ambassador) }));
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
  });

  it('approved Ambassador calling a priced tool with degraded+ungrounded logs status: uncharged (same as paid callers), not failed', async () => {
    regState.ambassador = true;
    regState.price = 10;
    regState.result = { _meta: { grounded: false, degraded: true } };
    const out = await runMeteredTool('lookup_sam_entity', { uei: 'ABC' }, { userEmail: 'amb@example.com' });
    expect(out.ok).toBe(true);
    expect(out.creditsCharged).toBe(0);
    expect(logCalls().at(-1)).toMatchObject({ status: 'uncharged', creditsCharged: 0 });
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
});

describe('#3074 — Reviewer A fixture cleanup: no named DLA person mailbox in proposal-chat-solicitation-facts test', () => {
  it('uses an obvious placeholder mailbox instead of a real government employee email', () => {
    const src = readFileSync(join(process.cwd(), 'src/app/api/app/proposal/chat/proposal-chat-solicitation-facts.route.unit.test.ts'), 'utf8');
    expect(src).not.toMatch(/BARISH@DLA\.MIL/i);
    expect(src).toContain('jane.doe@agency.gov');
  });
});
