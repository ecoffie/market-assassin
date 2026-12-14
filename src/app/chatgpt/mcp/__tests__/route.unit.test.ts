/**
 * /chatgpt/mcp — the ChatGPT profile edge, exercised through the real route handler
 * (mcp-handler + withMcpAuth + the MCP SDK), with only the billing seam, the signup
 * grant and the auto-recharge engine mocked so we can prove what is and is NOT called.
 *
 * Owner decisions under test (tasks/chatgpt-plugin-path-a.md):
 *   · tool set = the public MCP catalog (Eric, 2026-12-14, superseding the 15-tool freeze);
 *     any other name is unknown and never dispatched/billed
 *   · ChatGPT-audience tokens only (full-endpoint tokens + API keys → 401)
 *   · no credit footer, no _meta.credits, projection on content AND structuredContent
 *   · neutral refusals; no signup grant; no auto-recharge even when the balance is low
 */
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.MCP_OAUTH_SIGNING_SECRET = 'test-signing-secret-chatgpt';
process.env.MCP_OAUTH_ENABLED = 'true';

const runMeteredTool = vi.fn();
vi.mock('@/lib/mcp/metered', () => ({ runMeteredTool: (...a: unknown[]) => runMeteredTool(...a) }));
const grantSignupCreditsIfFirst = vi.fn(async () => 100);
vi.mock('@/lib/mcp/credits', () => ({ grantSignupCreditsIfFirst: (...a: unknown[]) => grantSignupCreditsIfFirst(...(a as [])) }));
const maybeAutoRecharge = vi.fn(async () => ({ charged: false }));
vi.mock('@/lib/mcp/autorecharge', () => ({
  maybeAutoRecharge: (...a: unknown[]) => maybeAutoRecharge(...(a as [])),
  AUTORECHARGE_SIGNAL_FLOOR: 20,
}));
const verifyApiKey = vi.fn(async (raw?: string | null) =>
  raw === 'mcp_live_good' ? { keyId: 'key_1', userEmail: 'buyer@example.com', scopes: [] } : null,
);
vi.mock('@/lib/mcp/api-keys', () => ({ verifyApiKey: (r?: string | null) => verifyApiKey(r) }));

const { POST } = await import('../route');
const { POST: CLAUDE_POST } = await import('@/app/mcp/[transport]/route');
const { issueAccessToken, OAUTH_RESOURCE, OAUTH_RESOURCE_CHATGPT } = await import('@/lib/mcp/oauth/tokens');
const { listMcpTools } = await import('@/lib/mcp/tool-registry');
const { chatgptToolResultFromMeteredError, CHATGPT_COMMERCE_LEAK } = await import('@/lib/mcp/chatgpt-profile');
const { PUBLIC_MCP_TOOLS } = await import('@/lib/mcp/public-catalog-config');

/** The 15 tools of the original (Oct 2026) submission: they keep the strictest term bans. */
const ORIGINAL_15 = new Set([
  'assess_market_depth', 'capability_market_match', 'find_capable_contractors', 'find_opportunities',
  'get_agency_intel', 'get_contractor_profile', 'get_expiring_contracts', 'get_keyword_coverage',
  'get_legislation_status', 'get_solicitation_documents', 'get_solicitation_incumbent', 'lookup_sam_entity',
  'lookup_solicitation', 'search_grants', 'search_past_contracts',
]);
/** Tools that create, change, delete or generate something: never advertised read-only. */
const WRITE_TOOLS = [
  'save_past_performance', 'schedule_market_search', 'update_market_schedule', 'delete_market_schedule',
  'generate_market_report', 'draft_proposal', 'draft_proposal_section',
];

const chatgptToken = () => issueAccessToken('buyer@example.com', 'mcpc_chatgpt', 'mcp', OAUTH_RESOURCE_CHATGPT).token;
const claudeToken = () => issueAccessToken('buyer@example.com', 'mcpc_claude').token;

function rpc(body: unknown, auth?: string): NextRequest {
  return new NextRequest('https://mcp.getmindy.ai/chatgpt/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18',
      ...(auth ? { authorization: `Bearer ${auth}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

/** Parse a JSON-RPC response that may come back as JSON or as one SSE `data:` frame. */
async function rpcResult(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  const data = text.trim().startsWith('{')
    ? text
    : text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).pop() ?? '';
  return JSON.parse(data) as Record<string, unknown>;
}

const listTools = (auth: string) => rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, auth);
const callTool = (auth: string, name: string, args: Record<string, unknown> = {}) =>
  rpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } }, auth);

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.restoreAllMocks());

describe('/chatgpt/mcp — auth + resource binding', () => {
  it('401 with a resource_metadata challenge pointing at the ChatGPT document', async () => {
    const res = await POST(rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain(
      'resource_metadata="https://mcp.getmindy.ai/.well-known/oauth-protected-resource/chatgpt/mcp"',
    );
  });

  it('rejects a full-endpoint (Claude) token', async () => {
    expect(OAUTH_RESOURCE).toBe('https://mcp.getmindy.ai/mcp');
    const res = await POST(listTools(claudeToken()));
    expect(res.status).toBe(401);
  });

  it('rejects an mcp_live_ API key (OAuth-only surface)', async () => {
    const res = await POST(listTools('mcp_live_good'));
    expect(res.status).toBe(401);
    expect(verifyApiKey).not.toHaveBeenCalled();
  });

  it('accepts a ChatGPT-audience token', async () => {
    const res = await POST(listTools(chatgptToken()));
    expect(res.status).toBe(200);
  });
});

describe('/chatgpt/mcp — tools/list', () => {
  it('lists exactly the public MCP catalog with ChatGPT copy + annotations', async () => {
    const body = await rpcResult(await POST(listTools(chatgptToken())));
    const tools = (body.result as { tools: Record<string, unknown>[] }).tools;
    expect(tools.map((t) => t.name).sort()).toEqual([...PUBLIC_MCP_TOOLS].sort());
    expect(tools).toHaveLength(PUBLIC_MCP_TOOLS.length);
    for (const t of tools) {
      expect(String(t.description), String(t.name)).not.toMatch(/Credits:|Mindy Pro|\$/);
      expect(String(t.title).length, String(t.name)).toBeGreaterThan(2);
      expect(t.annotations, String(t.name)).toMatchObject({ title: t.title });
      if (WRITE_TOOLS.includes(String(t.name))) continue;
      expect(t.annotations, String(t.name)).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true });
    }
  });

  it('write tools are never read-only on the wire; only delete_market_schedule is destructive', async () => {
    const body = await rpcResult(await POST(listTools(chatgptToken())));
    const tools = (body.result as { tools: { name: string; annotations: Record<string, unknown> }[] }).tools;
    const byName = new Map(tools.map((t) => [t.name, t.annotations]));
    for (const name of WRITE_TOOLS) {
      expect(byName.get(name), name).toMatchObject({ readOnlyHint: false });
      expect(byName.get(name)?.destructiveHint, name).toBe(name === 'delete_market_schedule');
    }
    expect(byName.get('delete_market_schedule')).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: true });
    expect(byName.get('save_past_performance')).toMatchObject({ idempotentHint: false, destructiveHint: false });
    expect(byName.get('get_balance')).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  });
});

/** Every `description` in a JSON schema, at any depth (properties, items, records, unions). */
function schemaDescriptions(s: unknown, path = '', out: [string, string][] = []): [string, string][] {
  if (!s || typeof s !== 'object') return out;
  const o = s as Record<string, unknown>;
  if (typeof o.description === 'string') out.push([path, o.description]);
  for (const [k, v] of Object.entries((o.properties as Record<string, unknown>) ?? {})) schemaDescriptions(v, path ? `${path}.${k}` : k, out);
  if (o.items) schemaDescriptions(o.items, `${path}[]`, out);
  if (o.additionalProperties && typeof o.additionalProperties === 'object') schemaDescriptions(o.additionalProperties, `${path}{}`, out);
  for (const key of ['anyOf', 'oneOf', 'allOf']) ((o[key] as unknown[]) ?? []).forEach((x, i) => schemaDescriptions(x, `${path}|${i}`, out));
  return out;
}
function withoutDescriptions(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(withoutDescriptions);
  if (!v || typeof v !== 'object') return v;
  return Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'description').map(([k, x]) => [k, withoutDescriptions(x)]));
}

/** Commerce + internal-label terms banned from every ChatGPT PARAMETER description (owner decision 2). */
const PARAM_BANNED: RegExp[] = [
  /\bcredits?\b/i, /\bprices?\b/i, /\bpricing\b/i, /\$/, /\bfree\b/i, /\bcosts?\b/i, /\bPro\b/, /\bupgrad/i,
  /\bsubscri/i, /\bbuy\b/i, /\bpurchas/i, /\bcheckout\b/i, /\btop[ -]?up\b/i,
  // internal labels / constants / table + field names / journey jargon found in the 2026-10-02 inventory
  /company_registered_/, /\bNOT_ELIGIBLE\b/, /\bELIGIBLE\b/, /\bUNKNOWN\b/, /MATCHED_CANDIDATE/, /\bFIND\b/,
  /generated_internal_id/, /query_summary/, /_meta\b/, /local table/i, /cached index/i, /client-side/i,
  /normalization/i, /first value/i, /current truth/i, /power-user/i, /\bper-call\b/i, /VCALENDAR/,
  /sam_opportunities|recompete_opportunities|agency_forecasts|BigQuery/,
];

describe('/chatgpt/mcp — parameter descriptions (owner decision 2)', () => {
  const listBoth = async () => {
    const mine = (await rpcResult(await POST(listTools(chatgptToken())))).result as { tools: Record<string, unknown>[] };
    const claudeReq = new NextRequest('https://mcp.getmindy.ai/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18', authorization: `Bearer ${claudeToken()}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    const claude = (await rpcResult(await CLAUDE_POST(claudeReq))).result as { tools: Record<string, unknown>[] };
    return { mine: mine.tools, claude: new Map(claude.tools.map((t) => [String(t.name), t])) };
  };

  it('no emitted parameter description (any depth) carries commerce or internal labels', async () => {
    const { mine } = await listBoth();
    const hits: string[] = [];
    let n = 0;
    for (const t of mine) {
      // The original 15 keep the strictest list; every public tool gets the commerce lens
      // (GovCon words such as "free-text" or "pricing volume" are not commerce).
      const banned = ORIGINAL_15.has(String(t.name)) ? PARAM_BANNED : [...CHATGPT_COMMERCE_LEAK, /\$\d/, /_meta\b/, /\bFIND\b/, /\bUNKNOWN\b/];
      for (const [path, d] of schemaDescriptions(t.inputSchema)) {
        n++;
        for (const re of banned) if (re.test(d)) hits.push(`${t.name}.${path}: ${re}`);
      }
    }
    expect(n).toBeGreaterThan(150); // the walk really saw the parameters
    expect(hits).toEqual([]);
  });

  it('no ChatGPT-facing string on the wire names a tool outside the public catalog', async () => {
    const { mine } = await listBoth();
    const allowed = new Set(mine.map((t) => String(t.name)));
    const registry = listMcpTools().map((t) => (t as { function: { name: string } }).function.name);
    const foreign = registry.filter((n) => !allowed.has(n));
    expect(foreign.length).toBeGreaterThan(5); // the hidden registry tools (CRM writes, admin, internal)
    const init = await rpcResult(await POST(rpc({
      jsonrpc: '2.0', id: 9, method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } },
    }, chatgptToken())));
    const initResult = init.result as { instructions?: string; serverInfo?: Record<string, unknown> };
    expect(initResult.instructions).toBeTruthy();
    const strings: [string, string][] = [
      ['instructions', String(initResult.instructions)],
      ['serverInfo', JSON.stringify(initResult.serverInfo ?? {})],
    ];
    for (const t of mine) {
      strings.push([`${t.name}.title`, String(t.title)], [`${t.name}.description`, String(t.description)]);
      for (const [path, d] of schemaDescriptions(t.inputSchema)) strings.push([`${t.name}.${path}`, d]);
    }
    const hits = strings.flatMap(([where, text]) => foreign.filter((n) => new RegExp(`\\b${n}\\b`).test(text)).map((n) => `${where}: ${n}`));
    expect(hits).toEqual([]);
  });

  it('every ChatGPT-facing copy string is commerce-free (owner term list; "credits" only in balance refusals)', async () => {
    const { mine } = await listBoth();
    const init = await rpcResult(await POST(rpc({
      jsonrpc: '2.0', id: 9, method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } },
    }, chatgptToken())));
    const initResult = init.result as { instructions?: string; serverInfo?: Record<string, unknown> };
    // [where, text, strict]: strict = the full owner term list (server-level copy + the original 15).
    const copy: [string, string, boolean][] = [
      ['instructions', String(initResult.instructions), true],
      ['serverInfo', JSON.stringify(initResult.serverInfo ?? {}), true],
    ];
    for (const t of mine) {
      const strict = ORIGINAL_15.has(String(t.name));
      copy.push([`${t.name}.title`, String(t.title), strict], [`${t.name}.description`, String(t.description), strict], [`${t.name}.annotations`, JSON.stringify(t.annotations), strict]);
      for (const [path, d] of schemaDescriptions(t.inputSchema)) copy.push([`${t.name}.${path}`, d, strict]);
    }
    const COMMERCE: RegExp[] = [
      /\$/, /\bprices?\b/i, /\bpricing\b/i, /\bbuy\b/i, /\bpurchas/i, /\btop[ -]up\b/i, /\bupgrad/i,
      /\bsubscri/i, /\bcheckout\b/i, /\bstripe\b/i, /\bplans?\b/i, /\bPro\b/, /getmindy\.ai\/mcp/i, /continue_url/,
    ];
    const hits = copy.flatMap(([where, text, strict]) =>
      (strict ? [...COMMERCE, /\bcredits?\b/i] : [...CHATGPT_COMMERCE_LEAK, /\$\d/, /\bplans?\b.*\bPro\b/]).filter((re) => re.test(text)).map((re) => `${where}: ${re}`));
    expect(hits).toEqual([]);

    // Refusal copy: commerce-free for every refusal code, even when the upstream message is a paywall.
    for (const code of ['insufficient_credits', 'team_pool_insufficient_credits', 'requires_pro', 'requires_paid_credits', 'rate_limited', 'billing_account_unresolved']) {
      const r = chatgptToolResultFromMeteredError('capability_market_match', {
        code, message: 'Top up at getmindy.ai/mcp — $49, upgrade to Pro', commercial: { required_credits: 50, available_credits: 45 },
      }, { requiredCredits: 50, availableCredits: 45 });
      const text = JSON.stringify(r);
      expect(COMMERCE.filter((re) => re.test(text)), code).toEqual([]);
      if (!/insufficient_credits/.test(code)) expect(r.content[0].text, code).not.toMatch(/\bcredits?\b/i);
    }
  });

  it('schema shape is identical to the Claude endpoint apart from description text', async () => {
    const { mine, claude } = await listBoth();
    for (const t of mine) {
      const c = claude.get(String(t.name))!;
      expect(c, String(t.name)).toBeDefined();
      expect(withoutDescriptions(t.inputSchema), String(t.name)).toEqual(withoutDescriptions(c.inputSchema));
    }
  });

  it('the overrides really reach the wire (and the Claude endpoint keeps the registry text)', async () => {
    const { mine, claude } = await listBoth();
    const prop = (tools: Record<string, unknown> | undefined, p: string) =>
      ((tools!.inputSchema as { properties: Record<string, { description?: string }> }).properties[p]).description;
    const myLimit = prop(mine.find((t) => t.name === 'get_expiring_contracts'), 'limit');
    const theirLimit = prop(claude.get('get_expiring_contracts'), 'limit');
    expect(myLimit).toBe('Records per page (default 25, max 200). Keep the default and page with offset.');
    expect(theirLimit).toMatch(/flood the context/);
    expect(prop(claude.get('find_opportunities'), 'uei')).toMatch(/company_registered_psc/);
    expect(prop(mine.find((t) => t.name === 'find_opportunities'), 'uei')).not.toMatch(/company_registered_psc/);
  });
});

describe('/chatgpt/mcp — tools/call', () => {
  it('an unknown / non-public tool is rejected and NEVER dispatched or billed', async () => {
    // add_contacts_to_crm is registered but HIDDEN from the public catalog (CRM stays off ChatGPT)
    for (const name of ['add_contacts_to_crm', 'totally_unknown']) {
      const body = await rpcResult(await POST(callTool(chatgptToken(), name)));
      const result = body.result as { isError?: boolean } | undefined;
      // SDK answers unknown tools either as a JSON-RPC error or an isError tool result.
      expect(Boolean(body.error) || result?.isError === true).toBe(true);
    }
    expect(runMeteredTool).not.toHaveBeenCalled();
  });

  it('success: one projection on content + structuredContent, no footer, no credits, no recharge, no grant', async () => {
    runMeteredTool.mockResolvedValue({
      ok: true,
      result: {
        query_summary: { query: 'cyber', interpreted_as: { open_now: 'Canonical discovery v2' } },
        horizons: {},
        _next: [
          { prompt: 'Watch?', tool: 'schedule_market_search', credits: 0 },
          { prompt: 'Add to CRM?', tool: 'add_contacts_to_crm', credits: 0 },
        ],
        _meta: { grounded: true, degraded: false, composition: 'opportunity_map_horizons_v1', discovery: { plan_version: 2 } },
      },
      creditsCharged: 10,
      balance: 3,
      needsRecharge: true, // low balance: the Claude edge would fire auto-recharge here
    });
    const body = await rpcResult(await POST(callTool(chatgptToken(), 'find_opportunities', { query: 'cyber' })));
    const result = body.result as { content: { text: string }[]; structuredContent: Record<string, unknown> };
    expect(result.content).toHaveLength(1); // no credit footer block
    const fromText = JSON.parse(result.content[0].text);
    expect(fromText).toEqual(result.structuredContent);
    expect(result.structuredContent._meta).toEqual({ grounded: true, degraded: false });
    expect((result.structuredContent.query_summary as Record<string, unknown>).interpreted_as).toBeUndefined();
    // schedule_market_search is public now, so its suggestion stays (credits stripped); the hidden CRM tool is dropped
    expect(result.structuredContent._next).toEqual([{ prompt: 'Watch?', tool: 'schedule_market_search' }]);
    expect(JSON.stringify(result)).not.toMatch(/credits|getmindy\.ai\/mcp|Top up/i);

    expect(runMeteredTool).toHaveBeenCalledWith('find_opportunities', { query: 'cyber' }, {
      userEmail: 'buyer@example.com', apiKeyId: null, channel: 'chatgpt',
    });
    expect(maybeAutoRecharge).not.toHaveBeenCalled();
    expect(grantSignupCreditsIfFirst).not.toHaveBeenCalled();
  });

  it('insufficient credits: neutral, non-error, no link/price/continue_url, nothing granted', async () => {
    runMeteredTool.mockResolvedValue({
      ok: false,
      creditsCharged: 0,
      balance: 45,
      error: {
        code: 'insufficient_credits',
        message: 'This request needs 50 credits and the account has 45. Nothing was charged. Account credits are managed outside this chat.',
        commercial: { error_code: 'INSUFFICIENT_CREDITS', required_credits: 50, available_credits: 45, credits_needed: 5, retryable: false, continuation_available: false, continue_url: null, tool_name: 'capability_market_match', message: 'x' },
      },
    });
    const body = await rpcResult(await POST(callTool(chatgptToken(), 'capability_market_match', { description: 'drones' })));
    const result = body.result as { isError?: boolean; content: { text: string }[]; structuredContent: Record<string, unknown> };
    expect(result.isError).toBeFalsy();
    expect(result.content[0].text).toBe(
      'This request needs 50 credits and the account has 45. Nothing was charged. Account credits are managed outside this chat.',
    );
    expect(result.structuredContent).not.toHaveProperty('continue_url');
    expect(JSON.stringify(result)).not.toMatch(/\$|price|buy|purchase|top up|upgrade|subscribe|checkout|stripe|getmindy\.ai\/mcp|continue/i);
    expect(grantSignupCreditsIfFirst).not.toHaveBeenCalled();
    expect(maybeAutoRecharge).not.toHaveBeenCalled();
  });

  it('per-user tools run as the verified OAuth user (token sub), never a caller-supplied email', async () => {
    runMeteredTool.mockResolvedValue({ ok: true, result: { ok: true }, creditsCharged: 0, balance: 50 });
    const calls: [string, Record<string, unknown>][] = [
      ['get_company_profile', {}],
      ['save_past_performance', { userEmail: 'attacker@example.com', vaultEmail: 'attacker@example.com', title: 'Ops support', customer: 'Navy', scope: 'Help desk', confirm_real: true }],
      ['list_market_schedules', { userEmail: 'attacker@example.com' }],
      ['schedule_market_search', { userEmail: 'attacker@example.com', name: 'Cyber watch', filters: { keyword: 'cyber' } }],
      ['update_market_schedule', { userEmail: 'attacker@example.com', schedule_id: 'abc', alerts_enabled: false }],
      ['delete_market_schedule', { userEmail: 'attacker@example.com', schedule_id: 'abc', confirm: true }],
      ['get_balance', {}],
      ['draft_proposal', { userEmail: 'attacker@example.com', vaultEmail: 'attacker@example.com', rfp_text: 'The contractor shall provide help desk support.' }],
      ['draft_proposal_section', { userEmail: 'attacker@example.com', vaultEmail: 'attacker@example.com', section_type: 'technical', rfp_text: 'The contractor shall provide help desk support.' }],
      ['generate_market_report', { userEmail: 'attacker@example.com', vaultEmail: 'attacker@example.com', keyword: 'help desk' }],
    ];
    for (const [name, args] of calls) {
      await rpcResult(await POST(callTool(chatgptToken(), name, args)));
    }
    expect(runMeteredTool).toHaveBeenCalledTimes(calls.length);
    for (const call of runMeteredTool.mock.calls) {
      // Same context shape the main endpoint builds for an OAuth user (token sub = email).
      // A caller-supplied email is only ever REPORTED as an unrecognised parameter; it is not identity.
      const { unrecognizedParams, ...identity } = call[2] as Record<string, unknown>;
      expect(identity, String(call[0])).toEqual({ userEmail: 'buyer@example.com', apiKeyId: null, channel: 'chatgpt' });
      expect(JSON.stringify(identity), String(call[0])).not.toMatch(/attacker/);
      // the dispatched ARGS never carry a caller-supplied identity either
      expect(JSON.stringify(call[1]), String(call[0])).not.toMatch(/attacker/);
      if (unrecognizedParams) expect((unrecognizedParams as { name: string }[]).map((p) => p.name).sort()).toEqual(expect.arrayContaining(['userEmail']));
    }
  });

  it('pool insufficient: neutral, no "ask your owner" sales framing', async () => {
    runMeteredTool.mockResolvedValue({
      ok: false, creditsCharged: 0, balance: 3,
      error: { code: 'team_pool_insufficient_credits', message: "Your team's shared credits are too low… ask your team owner about adding credits." },
    });
    const body = await rpcResult(await POST(callTool(chatgptToken(), 'search_grants', { keyword: 'x' })));
    const text = JSON.stringify(body.result);
    expect(text).toMatch(/needs 5 credits and the team's shared credit pool has 3/);
    expect(text).not.toMatch(/owner|adding credits/i);
  });
});
