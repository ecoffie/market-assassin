import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BID_GATES_DERIVE_PROMPT, BID_GATES_CALL } from '@/lib/proposal/bid-gates-prompt';
import { buildBidNoBidPrompt, parseAnalystJson, BID_NO_BID_SYSTEM, BID_NO_BID_CALL } from '@/lib/analyst/bid-no-bid-prompt';

/**
 * The bid gates and bid/no-bid prompts moved out of their routes so scripts/eval-bid-models.mts sends the exact
 * production request. The move must be byte-identical: the hashes below are of the prompts the routes built BEFORE
 * the move (origin/main's inline DERIVE_PROMPT, buildPrompt and system string, run on these fixed inputs). A change
 * here is a prompt change, which the GPT-4o retirement eval would then no longer be measuring.
 */

/** Fixed inputs: synthetic and public-shaped, no customer data. */
const OPP = {
  title: 'Base Operations Support Services', notice_type: 'Solicitation', department: 'DEPT OF THE NAVY',
  sub_tier: 'NAVFAC', office: 'NAVFAC SOUTHEAST', naics_code: '561210', psc_code: 'S216',
  set_aside_description: 'Total Small Business Set-Aside (FAR 19.5)', posted_date: '2019-03-01',
  response_deadline: '2019-04-15', pop_city: 'Jacksonville', pop_state: 'FL', pop_country: 'USA',
  solicitation_number: 'N69450-19-R-0001', attachments: [{ name: 'a.pdf' }, { name: 'b.pdf' }],
  description: 'The contractor shall provide facilities support. '.repeat(200),
};
const PROFILE = {
  naics_codes: ['561210', '561720', '238220', '236220', '541330', '541512', '561730', '562111', '999999'],
  business_type: 'SDVOSB', set_aside_preferences: ['SDVOSB', 'SB'], agencies: ['Navy', 'Army', 'VA', 'GSA', 'DHS', 'DOE'],
};
const COMPETITORS = ['ACME FACILITIES LLC', 'EXAMPLE SERVICES INC'];
const PREDECESSOR = '- Award N69450-14-D-0001, ceiling $40M, expires 2019-09-30';

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
const route = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('bid prompts are byte-identical to the pre-move routes', () => {
  it('bid/no-bid prompt, full input (profile, competitors, predecessor, long description)', () => {
    expect(sha(buildBidNoBidPrompt(OPP, PROFILE, COMPETITORS, PREDECESSOR))).toBe('addb7c06d5c578a214c5f2889bf0646a5da4f09e052e981fea2f3b9829b2948c');
  });
  it('bid/no-bid prompt, empty input', () => {
    expect(sha(buildBidNoBidPrompt({}, {}))).toBe('a09ca68b2ba6b2c641a638b3b133afbb206d4fdbfe83f26f9adc0d24f6b71c7e');
  });
  it('bid/no-bid system message and bid gates prompt', () => {
    expect(sha(BID_NO_BID_SYSTEM)).toBe('29490dcb2f5bb293d335b31f23605e88e54437dfebfdc279af5d541c3c70f277');
    expect(sha(BID_GATES_DERIVE_PROMPT)).toBe('ee05f5d47617d2063de51f9fe1bd5860e30493f1afa51721e93afa1b92a5e385');
  });
  it('call settings are the ones the routes sent', () => {
    expect(BID_GATES_CALL).toEqual({ maxTokens: 1200, temperature: 0.1, maxInputChars: 40000 });
    expect(BID_NO_BID_CALL).toEqual({ maxTokens: 1200, temperature: 0.2 });
  });
  it('the parser still accepts the full shape and rejects a missing field', () => {
    const ok = { recommendation: 'watch', score: 55, why_pursue: [], concerns: [], competitors_likely: [], effort_estimate: 'x', next_step: 'y' };
    expect(parseAnalystJson(JSON.stringify(ok))).toEqual(ok);
    expect(parseAnalystJson(JSON.stringify({ ...ok, score: '55' }))).toBeNull();
  });
});

describe('the routes send the shared prompt and settings (no inline copy left to drift)', () => {
  it('bid gates route', () => {
    const src = route('src/app/api/app/proposal/bid-gates/route.ts');
    expect(src).toContain("from '@/lib/proposal/bid-gates-prompt'");
    expect(src).not.toMatch(/const DERIVE_PROMPT = `/);
    expect(src).toMatch(/system: DERIVE_PROMPT,\s+user: doc\.extracted_text\.slice\(0, BID_GATES_CALL\.maxInputChars\),\s+json: true, maxTokens: BID_GATES_CALL\.maxTokens, temperature: BID_GATES_CALL\.temperature,/);
  });
  it('bid/no-bid route', () => {
    const src = route('src/app/api/analyst/bid-no-bid/route.ts');
    expect(src).toContain("from '@/lib/analyst/bid-no-bid-prompt'");
    expect(src).not.toMatch(/function buildPrompt\(/);
    expect(src).toMatch(/system: BID_NO_BID_SYSTEM,\s+user: prompt,\s+json: true,\s+maxTokens: BID_NO_BID_CALL\.maxTokens,\s+temperature: BID_NO_BID_CALL\.temperature,/);
  });
});
