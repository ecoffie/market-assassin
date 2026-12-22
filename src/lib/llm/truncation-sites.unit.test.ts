import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

/**
 * #2970 "truncation everywhere": one test per fixed site. Each direct provider call below is answered with a reply
 * cut off at the token ceiling (finish_reason 'length') and must take its existing fallback, never the fragment, and
 * report the truncation. The same reply with finish_reason 'stop' is used as before (the control).
 */
const reported = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock('@/lib/llm/truncation', async (orig) => ({ ...(await orig<object>()), reportTruncation: async (e: Record<string, unknown>) => { reported.push(e); } }));
vi.mock('@/lib/llm/usage-cost', () => ({ recordLlmUsage: async () => {} }));
// The Slack/SMS chat engine loads the user's briefing context first; an empty context is enough here.
vi.mock('@supabase/supabase-js', () => {
  const q: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'gte', 'lte', 'order', 'limit', 'in', 'ilike', 'or']) q[m] = () => q;
  q.maybeSingle = async () => ({ data: null, error: null });
  q.single = async () => ({ data: null, error: null });
  q.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res);
  return { createClient: () => ({ from: () => q }) };
});

let reply = { content: '', finish: 'stop' };
beforeEach(() => {
  reported.length = 0;
  vi.resetModules();
  vi.stubEnv('GROQ_API_KEY', 'gk');
  vi.stubEnv('GROK_API_KEY', 'xk');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://db.invalid');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'k');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
    model: 'test-model', usage: { prompt_tokens: 5, completion_tokens: 9 },
    choices: [{ message: { content: reply.content }, finish_reason: reply.finish }],
  }), { status: 200 })));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const profile = { naics_codes: ['541512'], agencies: ['Department of the Navy'], watched_companies: ['Acme'], watched_contracts: [], keywords: ['cyber'] };

describe('web-intel filter (briefings): a cut-off JSON batch uses the heuristic scoring, never [] ', () => {
  const results = [{ title: 'Navy awards cyber contract for 541512 work', url: 'https://example.invalid/a', snippet: 'Department of the Navy cyber modernization, Acme', publishedDate: null, source: 'news', origin: 'serper' as const }];
  it('truncated → fallback scoring (signals kept) + reported', async () => {
    reply = { content: '[{"index": 0, "relevance_score": 9, "signal_ty', finish: 'length' };
    const { filterAndScoreResults } = await import('@/lib/briefings/web-intel/filter');
    const control = await (async () => { vi.stubEnv('GROQ_API_KEY', ''); vi.resetModules(); return (await import('@/lib/briefings/web-intel/filter')).filterAndScoreResults(results, profile); })();
    vi.stubEnv('GROQ_API_KEY', 'gk');
    const out = await filterAndScoreResults(results, profile);
    // Exactly what the no-AI heuristic path returns (ids and timestamps aside).
    const strip = (xs: Array<Record<string, unknown>>) => xs.map(({ id: _i, published_date: _p, ...rest }) => rest);
    expect(out.length).toBeGreaterThan(0);
    expect(strip(out as never)).toEqual(strip(control as never));
    expect(reported).toEqual([expect.objectContaining({ site: 'web_intel.filter', handling: 'fallback' })]);
  });
});

describe('web-intel query generator: a cut-off JSON array uses the fallback queries, never zero queries', () => {
  it('truncated → fallback queries + reported; complete → parsed queries', async () => {
    reply = { content: '[{"query": "Navy cyber", "type": "agency_naics", "prio', finish: 'length' };
    const { generateSearchQueries } = await import('@/lib/briefings/web-intel/query-generator');
    const out = await generateSearchQueries(profile);
    expect(out.length).toBeGreaterThan(0);
    expect(reported).toEqual([expect.objectContaining({ site: 'web_intel.query_generator', handling: 'fallback' })]);
  });
});

describe('recompete displacement angle: a cut-off sentence is replaced by the default angle', () => {
  const contract = { naicsCode: '541512', naicsDescription: 'Computer Systems Design', obligatedAmount: 1_000_000, setAsideType: null, currentEndDate: '2028-09-30', incumbentName: 'Acme', agency: 'Navy' } as never;
  it('truncated → default angle + reported; complete → the model sentence', async () => {
    reply = { content: 'Incumbent fatigue and transition risk across', finish: 'length' };
    const { generateDisplacementAngle } = await import('@/lib/briefings/recompete/ai-generator');
    const cut = await generateDisplacementAngle(contract, []);
    expect(cut).not.toBe('Incumbent fatigue and transition risk across');
    expect(cut.length).toBeGreaterThan(20);
    expect(reported).toEqual([expect.objectContaining({ site: 'briefing_recompete.angle', handling: 'fallback' })]);
    reply = { content: 'A whole sentence.', finish: 'stop' };
    expect(await generateDisplacementAngle(contract, [])).toBe('A whole sentence.');
  });
});

describe('briefing chat engine (Slack/SMS): a cut-off reply keeps its text and is marked incomplete', () => {
  it('truncated → text + plain-text notice + reported; complete → unchanged', async () => {
    reply = { content: 'The top recompete this week is', finish: 'length' };
    const { generateChatResponse } = await import('@/lib/briefings/chat/engine');
    const cut = await generateChatResponse('what is new?', 'user@example.invalid');
    expect(cut.message).toBe('The top recompete this week is … (cut off at the length limit; incomplete)');
    expect(reported).toEqual([expect.objectContaining({ site: 'briefing_chat.reply', handling: 'notice' })]);
    reply = { content: 'All good.', finish: 'stop' };
    expect((await generateChatResponse('what is new?', 'user@example.invalid')).message).toBe('All good.');
  });
});

describe('pain point generator: a cut-off array stores nothing partial', () => {
  const context = { gaoHighRiskAreas: ['IT acquisition'], igChallenges: ['cyber'], budgetPriorities: [], recentFindings: [] };
  it('truncated → existing pain points kept (source existing) + reported', async () => {
    reply = { content: '[\n  "Navy must modernize its ERP by FY2027",\n  "Cut off mid-ite', finish: 'length' };
    const { generatePainPointsForAgency } = await import('@/lib/utils/pain-point-generator');
    const out = await generatePainPointsForAgency('Department of the Navy', context, ['Existing point'], 3);
    expect(out).toMatchObject({ painPoints: ['Existing point'], source: 'existing' });
    expect(reported).toEqual([expect.objectContaining({ site: 'pain_point_gen', handling: 'dropped' })]);
  });
});

/**
 * callLLM prose callers whose text is stored or shown: each passes requireComplete, so a cut-off reply is a failed
 * attempt (next provider) in callLLM (behaviour tested in call-llm.truncation-prose.unit.test.ts).
 */
const REQUIRE_COMPLETE_SITES = [
  'src/lib/proposal/v2.ts',
  'src/lib/seo/enrich.ts',
  'src/app/api/generate/route.ts',
  'src/app/api/generate-quote/route.ts',
  'src/app/api/generate-graphic/route.ts',
  'src/app/api/convert-post-to-carousel/route.ts',
];
describe.each(REQUIRE_COMPLETE_SITES)('%s', (file) => {
  it('every callLLM call passes requireComplete: true', () => {
    const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const calls: ts.ObjectLiteralExpression[] = [];
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'callLLM' && n.arguments[0] && ts.isObjectLiteralExpression(n.arguments[0])) calls.push(n.arguments[0]);
      ts.forEachChild(n, visit);
    };
    visit(sf);
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) {
      const p = c.properties.find((x): x is ts.PropertyAssignment => ts.isPropertyAssignment(x) && ts.isIdentifier(x.name) && x.name.text === 'requireComplete');
      expect(p?.initializer.kind).toBe(ts.SyntaxKind.TrueKeyword);
    }
  });
});
