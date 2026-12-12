import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeSearchWebTool, SEARCH_WEB, SEARCH_WEB_TOOL_DEF, DEFAULT_MAX_SEARCHES_PER_TURN, copiesDocumentText, privacyRefusal, callerKeyFor } from './search-web-tool';

describe('search_web tool', () => {
  it('exports the Ask tool name and a query-required schema', () => {
    expect(SEARCH_WEB).toBe('search_web');
    expect(SEARCH_WEB_TOOL_DEF.function.name).toBe('search_web');
    expect(SEARCH_WEB_TOOL_DEF.function.parameters.required).toEqual(['query']);
  });

  it('returns available=false when Serper is not configured (known gap)', async () => {
    const tool = makeSearchWebTool({
      isConfigured: () => false,
      search: vi.fn(),
    });
    const out = await tool.execute({ query: 'NPS deferred maintenance CRS' });
    expect(out).toMatchObject({
      ok: true,
      grounded: false,
      available: false,
      count: 0,
    });
    expect(String(out.note)).toMatch(/known gap/i);
  });

  it('returns grounded hits from Serper and caps results', async () => {
    const search = vi.fn().mockResolvedValue(
      Array.from({ length: 12 }, (_, i) => ({
        title: `Hit ${i}`,
        url: `https://example.gov/${i}`,
        snippet: `Snippet ${i}`,
        source: 'example.gov',
        publishedDate: null,
      })),
    );
    const tool = makeSearchWebTool({ isConfigured: () => true, search });
    const out = await tool.execute({ query: 'Legacy Restoration Fund bill' });
    expect(search).toHaveBeenCalledWith(['Legacy Restoration Fund bill'], expect.objectContaining({ includeNews: true }));
    expect(out).toMatchObject({ ok: true, grounded: true, available: true, count: 8 });
    expect((out.results as unknown[]).length).toBe(8);
  });

  it('returns grounded=false when search runs empty', async () => {
    const tool = makeSearchWebTool({
      isConfigured: () => true,
      search: vi.fn().mockResolvedValue([]),
    });
    const out = await tool.execute({ query: 'obscure query xyz' });
    expect(out).toMatchObject({ ok: true, grounded: false, available: true, count: 0 });
    expect(String(out.note)).toMatch(/Do not fabricate/i);
  });

  it('refuses a missing query', async () => {
    const tool = makeSearchWebTool({ isConfigured: () => true, search: vi.fn() });
    const out = await tool.execute({});
    expect(out).toMatchObject({ ok: false, error: 'missing_query' });
  });
});

describe('search_web server-side controls (Agent 4 review)', () => {
  const hits = [{ title: 'GAO-25-1', url: 'https://www.gao.gov/x', snippet: 's' }];
  const mk = (extra: Parameters<typeof makeSearchWebTool>[0] = {}) => {
    const search = vi.fn(async () => hits);
    const usage: unknown[] = [];
    const tool = makeSearchWebTool({ deps: { isConfigured: () => true, search }, onUsage: (u) => usage.push(u), ...extra });
    return { tool, search, usage };
  };

  it('caps searches per turn (default 5) with an honest limit_reached result and no outside call', async () => {
    const { tool, search, usage } = mk();
    for (let i = 0; i < DEFAULT_MAX_SEARCHES_PER_TURN; i++) expect((await tool.execute({ query: `q ${i}` })).grounded).toBe(true);
    const sixth = await tool.execute({ query: 'one more' });
    expect(sixth).toMatchObject({ ok: true, grounded: false, limit_reached: true, count: 0 });
    expect(search).toHaveBeenCalledTimes(DEFAULT_MAX_SEARCHES_PER_TURN);
    expect(usage.at(-1)).toMatchObject({ outcome: 'limit_reached', call: 6 });
  });

  it('refuses a query with the caller or workspace email, never sending it out', async () => {
    const { tool, search, usage } = mk({ forbidden: { emails: ['Owner@Example.com', null] } });
    const r = await tool.execute({ query: 'contracts for owner@example.com company' });
    expect(r).toMatchObject({ ok: false, refused: true, error: 'query_refused' });
    expect(search).not.toHaveBeenCalled();
    expect(usage[0]).toMatchObject({ outcome: 'refused', refusedBecause: 'email' });
  });

  it('refuses a query with a known UEI', async () => {
    const { tool, search } = mk({ forbidden: { ueis: ['ABCDEFGH1234'] } });
    expect(await tool.execute({ query: 'awards abcdefgh1234' })).toMatchObject({ refused: true });
    expect(search).not.toHaveBeenCalled();
  });

  it('refuses 8+ consecutive words copied from this turn\'s document excerpts; allows a short overlap', async () => {
    const documentText = 'Section L: the offeror shall provide a staffing plan that covers all three shifts at the medical center.';
    const { tool, search } = mk({ documentText });
    expect(await tool.execute({ query: 'offeror shall provide a staffing plan that covers all three shifts' })).toMatchObject({ refused: true });
    expect(copiesDocumentText('staffing plan medical center GAO findings', documentText)).toBe(false);
    expect((await tool.execute({ query: 'VA medical center staffing GAO report' })).grounded).toBe(true);
    expect(search).toHaveBeenCalledTimes(1);
  });

  it('logs one usage record per call with no query text and no credit amount', async () => {
    const { tool, usage } = mk();
    await tool.execute({ query: 'NPS deferred maintenance CRS' });
    expect(usage).toEqual([{ tool: 'search_web', outcome: 'ok', call: 1, queryLength: 28, resultCount: 1 }]);
    expect(JSON.stringify(usage)).not.toMatch(/deferred|maintenance|credit/i);
  });

  it('a failing usage logger never breaks the search', async () => {
    const tool = makeSearchWebTool({ deps: { isConfigured: () => true, search: async () => hits }, onUsage: () => { throw new Error('log down'); } });
    expect((await tool.execute({ query: 'GAO' })).grounded).toBe(true);
  });

  it('tells the model web findings are unverified and other GovCon platforms are never cited', async () => {
    expect(privacyRefusal('plain query', {})).toBeNull();
    const { tool } = mk();
    expect(String((await tool.execute({ query: 'GAO' })).note)).toMatch(/unverified open-web results.*Never cite other GovCon data platforms/);
  });
});

describe('search_web corrections (Agent 4 re-review of #2204)', () => {
  const hits = [{ title: 'GAO-25-1', url: 'https://www.gao.gov/x', snippet: 's' }];

  it('guards text that find_my_documents returns DURING the turn (per-turn accumulator, read per call)', async () => {
    // Mirrors the chat route: the guard reads an accumulator the find_my_documents wrapper appends to.
    const turnDocumentTexts: string[] = [];
    const search = vi.fn(async () => hits);
    const tool = makeSearchWebTool({ deps: { isConfigured: () => true, search }, documentText: () => turnDocumentTexts.join('\n'), onUsage: () => {} });
    const q = 'contractor shall maintain a minimum staffing level of twelve licensed technicians';
    expect((await tool.execute({ query: q })).grounded).toBe(true); // nothing retrieved yet
    turnDocumentTexts.push(JSON.stringify({ ok: true, results: [{ excerpt: 'The contractor shall maintain a minimum staffing level of twelve licensed technicians on site.' }] }));
    expect(await tool.execute({ query: q })).toMatchObject({ refused: true, error: 'query_refused' });
    expect(search).toHaveBeenCalledTimes(1);
  });

  it('attributes each usage record by a hashed caller key and session id, never the raw email or query', async () => {
    const usage: Array<Record<string, unknown>> = [];
    const email = 'Owner@Example.com';
    const tool = makeSearchWebTool({
      deps: { isConfigured: () => true, search: async () => hits },
      attribution: { callerKey: callerKeyFor(email), sessionId: '11111111-2222-4333-8444-555555555555' },
      onUsage: (u) => usage.push(u as unknown as Record<string, unknown>),
    });
    await tool.execute({ query: 'Legacy Restoration Fund bill status' });
    expect(usage[0]).toMatchObject({ outcome: 'ok', callerKey: callerKeyFor('owner@example.com'), sessionId: '11111111-2222-4333-8444-555555555555' });
    expect(String(usage[0].callerKey)).toMatch(/^u_[0-9a-f]{16}$/);
    const serialized = JSON.stringify(usage);
    expect(serialized).not.toMatch(/owner@example\.com/i);
    expect(serialized).not.toMatch(/Legacy|Restoration/);
  });

  it('callerKeyFor is stable, case-insensitive and empty for no email', () => {
    expect(callerKeyFor(' A@B.com ')).toBe(callerKeyFor('a@b.com'));
    expect(callerKeyFor('a@b.com')).not.toBe(callerKeyFor('c@d.com'));
    expect(callerKeyFor('')).toBeUndefined();
    expect(callerKeyFor(null)).toBeUndefined();
  });
});

describe('chat route wiring for the search_web guard', () => {
  const route = readFileSync(join(__dirname, '../../app/api/app/chat/route.ts'), 'utf8');
  it('feeds the attached documents, connected files and every find_my_documents result into the guard, with attribution', () => {
    expect(route).toMatch(/const turnDocumentTexts: string\[\] = \[documentContext\?\.block, connectedFiles\?\.block\]\.filter\(\(t\): t is string => !!t\);/);
    // + every pursuit document text read this turn (#2091: search_my_pursuit_documents excerpts are guarded too)
    expect(route).toMatch(/documentText: \(\) => \[\.\.\.turnDocumentTexts, \.\.\.pursuitDocTexts\]\.join\('\\n'\),/);
    expect(route).toMatch(/attribution: \{ callerKey: callerKeyFor\(auth\.email\), sessionId: turnSessionId \},/);
    expect(route).toMatch(/return myDocs\.execute\(a\)\.then\(\(r\) => \{\n\s+try \{ turnDocumentTexts\.push\(JSON\.stringify\(r\)\); \}/);
  });
});

describe('no contact details leave while private excerpts are in context', () => {
  const excerpt = 'Questions to the CO: j.sample@agency.example, 202-555-0147.';
  it('a query carrying an email or phone from a SHORT excerpt is refused (contact_detail)', () => {
    expect(privacyRefusal('j.sample@agency.example contract', { documentText: excerpt })).toBe('contact_detail');
    expect(privacyRefusal('call 202 555 0147 about recompete', { documentText: excerpt })).toBe('contact_detail');
    expect(privacyRefusal('DSN 312 roofing office', { documentText: excerpt })).toBe('contact_detail');
  });
  it('a general phrase still passes, and with no private text in context nothing changes', () => {
    expect(privacyRefusal('Fort Bragg roofing recompete', { documentText: excerpt })).toBeNull();
    expect(privacyRefusal('j.sample@agency.example contract', { documentText: '' })).toBeNull();
  });
  it('the tool refuses before any outside call', async () => {
    const search = vi.fn();
    const tool = makeSearchWebTool({ documentText: () => excerpt, search } as never);
    const out = await tool.execute({ query: 'email j.sample@agency.example about the RFP' });
    expect(out).toMatchObject({ ok: false, refused: true, error: 'query_refused' });
    expect(search).not.toHaveBeenCalled();
  });
});

describe('private pursuit documents need a real session', () => {
  it('the chat route grants document reads only for a session, never an email-action token', () => {
    const route = readFileSync(join(process.cwd(), 'src/app/api/app/chat/route.ts'), 'utf8');
    expect(route).toContain("{ pursuitDocs, strongAuth: auth.method === 'session' }");
    expect(route).not.toContain('{ pursuitDocs, strongAuth: true }');
    const authSrc = readFileSync(join(process.cwd(), 'src/lib/api-auth.ts'), 'utf8');
    expect(authSrc).toMatch(/return \{ authenticated: true, email: email\.toLowerCase\(\), method: 'token' \};/);
  });
});

describe('web search is OFF for the rest of a conversation that read private documents', () => {
  const deps = () => ({ isConfigured: () => true, search: vi.fn(async () => ({ results: [{ title: 't', url: 'https://x.example', snippet: 's' }] })) });
  it('same turn: after a document read, even a short confidential project name never leaves', async () => {
    const d = deps();
    let readPrivateDocs = false;
    const tool = makeSearchWebTool({ deps: d as never, disabled: () => readPrivateDocs });
    readPrivateDocs = true; // search_my_pursuit_documents just returned documents this turn
    const out = await tool.execute({ query: 'Project Bluefin' });
    expect(out).toMatchObject({ ok: false, disabled: true, available: false });
    expect(String((out as { note: string }).note)).toMatch(/Web search is off in chats that read your private documents/);
    expect(d.search).not.toHaveBeenCalled();
  });
  it('follow-up turn: the conversation already read documents, so search is off from the first call', async () => {
    const d = deps();
    const tool = makeSearchWebTool({ deps: d as never, disabled: () => true });
    expect(await tool.execute({ query: 'GAO report on facility maintenance' })).toMatchObject({ disabled: true });
    expect(d.search).not.toHaveBeenCalled();
  });
  it('the chat route keeps it on the CONVERSATION: an earlier read (persisted trace) or this turn\'s read, failing closed', () => {
    const route = readFileSync(join(process.cwd(), 'src/app/api/app/chat/route.ts'), 'utf8');
    expect(route).toContain('if (await sessionHasReadPrivateDocs(sessionId)) privateDocsReadFlag.read = true;');
    expect(route).toContain('if ((kept ?? []).length > 0) privateDocsReadFlag.read = true;');
    expect(route).toContain('disabled: () => privateDocsReadFlag.read,');
    // The marker is still written on the turn that read private documents (now alongside the quality-sample fields).
    expect(route).toContain("trace: { ...turnTrace, ...(privateDocsReadFlag.read ? { private_docs_read: true } : {}), ...evidenceFields },");
    // A DB error throws into hasPrivateDocsMarker, which answers TRUE (fail closed; private-docs-marker.unit.test.ts).
    expect(route).toMatch(/\.eq\('trace->>private_docs_read', 'true'\)[\s\S]{0,80}\.limit\(1\);\s*\n\s*if \(error\) throw new Error/);
    expect(route).toContain('return hasPrivateDocsMarker(sessionId, {');
    expect(route).toContain('kvGet: (key) => kv.get(key),');
  });
});

describe('the private-docs flag is stored before the client can send a follow-up', () => {
  it('a turn that read private documents persists BEFORE "done" and the stream close (both paths)', () => {
    const route = readFileSync(join(process.cwd(), 'src/app/api/app/chat/route.ts'), 'utf8');
    const main = route.indexOf('if (privateDocsReadFlag.read) await persistTurn();');
    expect(main).toBeGreaterThan(-1);
    const doneAfterMain = route.indexOf("send({ type: 'done' });", main);
    const closeAfterMain = route.indexOf('closeStream();', main);
    expect(doneAfterMain).toBeGreaterThan(main);
    expect(route.slice(main, doneAfterMain)).not.toContain('closeStream();');
    expect(closeAfterMain).toBeGreaterThan(doneAfterMain);
    const rm = route.indexOf('if (privateDocsReadFlag.read) await persistRm();');
    expect(rm).toBeGreaterThan(-1);
    expect(route.slice(rm, route.indexOf("send({ type: 'done' });", rm))).not.toContain('closeStream();');
  });
});

