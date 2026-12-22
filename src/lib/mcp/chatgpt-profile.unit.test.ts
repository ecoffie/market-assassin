/**
 * The ChatGPT MCP profile (/chatgpt/mcp) — tool set, copy, annotations, instructions,
 * projection and neutral refusals. Owner decisions: tasks/chatgpt-plugin-path-a.md
 * (incl. Eric's 2026-12-14 decision: the ChatGPT app matches the full public catalog).
 *
 * Fixtures under __fixtures__/chatgpt-profile/ were CAPTURED from the real tool
 * functions on 2026-10-02 (read-only calls; government contact details redacted), so the
 * projection is tested against real output shapes, not guessed ones.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CHATGPT_COMMERCE_LEAK,
  CHATGPT_TOOL_COPY,
  CHATGPT_SERVER_INFO,
  CHATGPT_SERVER_INSTRUCTIONS,
  CHATGPT_META_ALLOW,
  CHATGPT_META_DENY_DOCUMENTED,
  CHATGPT_PARAM_COPY,
  chatgptAnnotations,
  chatgptEntryFor,
  chatgptInputSchema,
  chatgptRegistrationList,
  chatgptToolResultFromMeteredError,
  isChatgptTool,
  projectChatgptResult,
  scrubForChatgpt,
} from './chatgpt-profile';
import { buildChatgptRefusal, CHATGPT_REFUSAL_CODES } from './chatgpt-refusals';
import { mcpRegistrationList, toolWriteKind } from './tool-schemas';
import { listMcpTools } from './tool-registry';
import { annotateResultContract } from './result-contract';
import { annotateIgnoredParams } from './unknown-params';
import { HIDDEN_FROM_PUBLIC_MCP, isPublicMcpTool, PUBLIC_MCP_TOOLS } from './public-catalog-config';

const FIX = join(__dirname, '__fixtures__', 'chatgpt-profile');
const load = (name: string) => JSON.parse(readFileSync(join(FIX, `${name}.json`), 'utf8')) as Record<string, unknown>;

/** The Phase-1 15 (frozen 2026-10-03). Their copy keeps the strict commerce word list below. */
const ORIGINAL_15 = [
  'find_opportunities', 'lookup_solicitation', 'get_solicitation_documents', 'get_solicitation_incumbent',
  'get_expiring_contracts', 'search_past_contracts', 'search_grants', 'find_capable_contractors',
  'get_contractor_profile', 'lookup_sam_entity', 'assess_market_depth', 'get_agency_intel',
  'get_legislation_status', 'capability_market_match', 'get_keyword_coverage',
];
/** What the ChatGPT surface serves: the public catalog, nothing derived from a second list. */
const PUBLIC = [...PUBLIC_MCP_TOOLS];
const ALL_TOOL_NAMES = listMcpTools().map((t) => (t as { function: { name: string } }).function.name);
/** Registered tools that are NOT public: callable nowhere on this surface, so never named on it. */
const HIDDEN = ALL_TOOL_NAMES.filter((n) => !isPublicMcpTool(n));
const foreignToolsIn = (text: string) => HIDDEN.filter((n) => new RegExp(`\\b${n}\\b`).test(text));

/** Commerce words banned from the ORIGINAL 15 descriptions and from refusal copy. Word-bounded so
 *  legitimate GovCon vocabulary ("buyer", "buying office") is not a false positive. */
const BANNED: RegExp[] = [
  /\$/, /\bprices?\b/i, /\bpricing\b/i, /\bbuy\b/i, /\bpurchas/i, /\btop[ -]?up\b/i, /\bupgrad/i,
  /\bsubscri/i, /\bcheckout\b/i, /\bstripe\b/i, /getmindy\.ai\/mcp/i, /\bcontinue/i,
];
const bannedHits = (text: string) => BANNED.filter((re) => re.test(text)).map(String);
/** Mindy-commerce wording banned from EVERY tool's copy (GovCon "price-to-win" / "pricing volume" is not commerce). */
const leakHits = (text: string) => CHATGPT_COMMERCE_LEAK.filter((re) => re.test(text)).map(String);

// zod 4 keeps .describe() text on the inner type of an optional()
function descOf(s: unknown): string | undefined {
  const t = s as { unwrap?: () => { description?: string }; description?: string };
  return t.description ?? (typeof t.unwrap === 'function' ? t.unwrap().description : undefined);
}

function allKeys(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) v.forEach((x) => allKeys(x, out));
  else if (v && typeof v === 'object') {
    for (const [k, val] of Object.entries(v)) { out.add(k); allKeys(val, out); }
  }
  return out;
}
function metaObjects(v: unknown, out: Record<string, unknown>[] = []): Record<string, unknown>[] {
  if (Array.isArray(v)) v.forEach((x) => metaObjects(x, out));
  else if (v && typeof v === 'object') {
    for (const [k, val] of Object.entries(v)) {
      if (k === '_meta' && val && typeof val === 'object') out.push(val as Record<string, unknown>);
      metaObjects(val, out);
    }
  }
  return out;
}

describe('tool set = the public catalog (Eric, 2026-12-14)', () => {
  it('the ChatGPT tool set EQUALS the public MCP catalog (same names, no extras, no omissions)', () => {
    const names = chatgptRegistrationList().map((r) => r.name);
    expect(new Set(names).size).toBe(names.length);
    expect([...names].sort()).toEqual([...PUBLIC].sort());
    expect(names).toHaveLength(PUBLIC.length);
    // the same set the Claude/general endpoint is built from
    expect([...names].sort()).toEqual(mcpRegistrationList().map((e) => e.name).sort());
  });

  it('there is no hand-maintained allowlist: the module exports none', async () => {
    const ns = await import('./chatgpt-profile');
    expect('CHATGPT_TOOL_ALLOWLIST' in ns).toBe(false);
  });

  it('isChatgptTool is true for every public tool and false for every hidden or unknown name', () => {
    for (const n of PUBLIC) expect(isChatgptTool(n), n).toBe(true);
    for (const n of Object.keys(HIDDEN_FROM_PUBLIC_MCP)) expect(isChatgptTool(n), n).toBe(false);
    for (const n of ['nope', '', 'add_contacts_to_crm', 'get_winning_playbook']) expect(isChatgptTool(n), n).toBe(false);
  });

  it('the original Path-A 15 are all still present (the change only adds)', () => {
    const names = new Set(chatgptRegistrationList().map((r) => r.name));
    for (const n of ORIGINAL_15) expect(names.has(n), n).toBe(true);
  });

  it('write and drafting tools that were never on the old 15 are on the surface', () => {
    const names = new Set(chatgptRegistrationList().map((r) => r.name));
    for (const n of ['get_balance', 'get_company_profile', 'save_past_performance', 'schedule_market_search', 'list_market_schedules',
      'update_market_schedule', 'delete_market_schedule', 'draft_proposal', 'draft_proposal_section', 'generate_market_report']) {
      expect(names.has(n), n).toBe(true);
    }
  });

  it('ChatGPT copy exists only for public tools (a rename or un-publish fails registration loudly)', () => {
    const pub = new Set(PUBLIC);
    for (const n of [...Object.keys(CHATGPT_TOOL_COPY), ...Object.keys(CHATGPT_PARAM_COPY)]) expect(pub.has(n), n).toBe(true);
  });

  it('reuses the registry input schemas (same params; only description text may differ)', () => {
    const full = new Map(mcpRegistrationList().map((e) => [e.name, e]));
    for (const e of chatgptRegistrationList()) {
      expect(Object.keys(e.inputSchema).sort()).toEqual(Object.keys(full.get(e.name)!.inputSchema).sort());
    }
  });

  describe('a tool published tomorrow reaches ChatGPT with no change to this module', () => {
    afterEach(() => {
      vi.doUnmock('./public-catalog-config');
      vi.resetModules();
    });

    it('publishing a registered tool adds it, with scrubbed registry copy and the registry annotations', async () => {
      const candidate = 'search_sbir'; // registered, hidden, and has NO ChatGPT copy entry
      expect(isPublicMcpTool(candidate)).toBe(false);
      expect(CHATGPT_TOOL_COPY[candidate]).toBeUndefined();
      vi.resetModules();
      vi.doMock('./public-catalog-config', async (orig) => {
        const real = await orig<typeof import('./public-catalog-config')>();
        const names = new Set([...real.PUBLIC_MCP_TOOLS, candidate]);
        return { ...real, PUBLIC_MCP_TOOLS: [...names], isPublicMcpTool: (n: string) => names.has(n) };
      });
      const fresh = await import('./chatgpt-profile');
      const entries = fresh.chatgptRegistrationList();
      expect(entries).toHaveLength(PUBLIC.length + 1);
      const added = entries.find((e) => e.name === candidate)!;
      expect(added).toBeDefined();
      const registry = (await import('./tool-schemas')).mcpRegistrationList().find((e) => e.name === candidate)!;
      expect(added.annotations).toEqual({ ...registry.annotations, title: registry.title });
      expect(added.description.length).toBeGreaterThan(20);
      expect(fresh.isChatgptTool(candidate)).toBe(true);
    });
  });
});

describe('fallback copy for a public tool with no ChatGPT entry', () => {
  const synthetic = (over: Partial<ReturnType<typeof mcpRegistrationList>[number]> = {}) => ({
    name: 'future_tool',
    title: 'Future Tool',
    description:
      'Find things for the user. Credits: 5. Pass userEmail to load the vault. Then run export_proposal on the result. Returns a list. Top up at getmindy.ai/mcp for more.',
    inputSchema: {},
    annotations: { title: 'Future Tool', readOnlyHint: true, destructiveHint: undefined, idempotentHint: true, openWorldHint: true },
    ...over,
  });

  it('drops every sentence that contradicts the surface and keeps the rest verbatim', () => {
    const e = chatgptEntryFor(synthetic() as never);
    expect(e.description).toBe('Find things for the user. Returns a list.');
    expect(e.title).toBe('Future Tool');
  });

  it('never leaves an empty description', () => {
    const e = chatgptEntryFor(synthetic({ description: 'Credits: 5.' }) as never);
    expect(e.description).toBe('Future Tool.');
  });

  it('keeps the registry annotations, so a registry-declared write stays a write', () => {
    const write = chatgptEntryFor(synthetic({
      annotations: { title: 'Future Tool', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    }) as never);
    expect(write.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: false });
  });

  it('scrubs a parameter description that carries per-call cost talk, and only that sentence', () => {
    const base = mcpRegistrationList().find((e) => e.name === 'search_contractors')!.inputSchema;
    const registryText = descOf((base as Record<string, unknown>).limit)!;
    expect(registryText).toMatch(/per-call cost/);
    const mine = chatgptInputSchema('search_contractors', base);
    expect(descOf((mine as Record<string, unknown>).limit)).toBe('Max rows (default 50, max 100).');
    expect(descOf((base as Record<string, unknown>).limit)).toBe(registryText); // registry untouched
  });

  it('scrubForChatgpt does not touch GovCon vocabulary that merely sounds commercial', () => {
    const text = 'Price-to-win labor rates for a pricing volume. Use a free-text keyword. Required plans are listed.';
    expect(scrubForChatgpt(text)).toBe(text);
  });

  it('the scrub leaves every REAL public registry description clean and non-empty', () => {
    for (const e of mcpRegistrationList()) {
      const out = scrubForChatgpt(e.description);
      // get_balance's whole registry text is credit talk, so it has explicit copy and nothing survives
      if (e.name !== 'get_balance') expect(out.length, e.name).toBeGreaterThan(40);
      expect(leakHits(out), e.name).toEqual([]);
      expect(foreignToolsIn(out), e.name).toEqual([]);
      expect(out, e.name).not.toMatch(/userEmail/);
    }
  });
});

describe('ChatGPT-only parameter descriptions (owner decision 2)', () => {
  const registryParams = (tool: string) =>
    new Set(Object.keys(mcpRegistrationList().find((e) => e.name === tool)!.inputSchema));

  it('every override names a public tool and a parameter the registry really has', () => {
    for (const [tool, params] of Object.entries(CHATGPT_PARAM_COPY)) {
      expect(isChatgptTool(tool)).toBe(true);
      const known = registryParams(tool);
      for (const p of Object.keys(params ?? {})) expect(known.has(p), `${tool}.${p}`).toBe(true);
    }
  });

  it('drift guard: an override for a nonexistent parameter throws', () => {
    const base = mcpRegistrationList().find((e) => e.name === 'search_grants')!.inputSchema;
    expect(() => chatgptInputSchema('search_grants', base, { not_a_param: 'x' })).toThrow(/search_grants\.not_a_param/);
  });

  it('does not mutate the registry shape it is given', () => {
    const base = mcpRegistrationList().find((e) => e.name === 'find_capable_contractors')!.inputSchema;
    const before = descOf((base as Record<string, unknown>).limit);
    const mine = chatgptInputSchema('find_capable_contractors', base);
    expect(descOf((base as Record<string, unknown>).limit)).toBe(before);
    expect(descOf((mine as Record<string, unknown>).limit)).not.toBe(before);
    expect(before).toMatch(/per-call cost/); // the registry (Claude) text is still the registry text
  });

  it('overridden params keep optionality; the description is the ChatGPT text', () => {
    const full = new Map(mcpRegistrationList().map((e) => [e.name, e]));
    for (const e of chatgptRegistrationList()) {
      const overrides = CHATGPT_PARAM_COPY[e.name] ?? {};
      for (const [p, text] of Object.entries(overrides)) {
        const mine = (e.inputSchema as Record<string, { isOptional(): boolean; description?: string }>)[p];
        const theirs = (full.get(e.name)!.inputSchema as Record<string, { isOptional(): boolean }>)[p];
        expect(mine.isOptional(), `${e.name}.${p}`).toBe(theirs.isOptional());
        expect(descOf(mine)).toBe(text);
      }
    }
  });

  it('no parameter of any tool carries commerce wording or names a non-public tool', () => {
    let checked = 0;
    for (const e of chatgptRegistrationList()) {
      for (const [p, schema] of Object.entries(e.inputSchema)) {
        const d = descOf(schema);
        if (d === undefined) continue;
        checked++;
        expect(leakHits(d), `${e.name}.${p}`).toEqual([]);
        expect(foreignToolsIn(d), `${e.name}.${p}`).toEqual([]);
      }
    }
    expect(checked).toBeGreaterThan(200);
  });
});

describe('descriptions + titles', () => {
  for (const name of ORIGINAL_15) {
    const copy = CHATGPT_TOOL_COPY[name];
    it(`${name} (original 15): ≤600 chars, no commerce, no internals`, () => {
      expect(copy.description.length).toBeLessThanOrEqual(600);
      expect(bannedHits(copy.description)).toEqual([]);
      expect(copy.description).not.toMatch(/Credits:/);
      expect(copy.description).not.toMatch(/Mindy Pro/i);
      expect(copy.description).not.toMatch(/RESOLVED_SOLICITATION|MATCHED_CANDIDATE|DIRECT_MATCH|grounded=|host_rules|presentation\./);
      expect(copy.description).not.toMatch(/sam_opportunities|recompete_opportunities|agency_forecasts|institute_sources|usaspending\.awards|BigQuery/);
      expect(copy.description).not.toMatch(/Potato|first-value|FIND-first/i);
      expect(bannedHits(copy.title)).toEqual([]);
    });
  }

  it('every tool has a title and a description of a sensible length, free of commerce and internals', () => {
    const titles = new Set<string>();
    for (const e of chatgptRegistrationList()) {
      expect(e.title.length, e.name).toBeGreaterThan(2);
      expect(titles.has(e.title), `duplicate title ${e.title}`).toBe(false);
      titles.add(e.title);
      expect(e.description.length, e.name).toBeGreaterThan(80);
      expect(e.description.length, e.name).toBeLessThanOrEqual(900);
      for (const text of [e.title, e.description]) {
        expect(leakHits(text), e.name).toEqual([]);
        expect(text, e.name).not.toMatch(/Credits:|Mindy Pro|userEmail|\$\d/);
        expect(text, e.name).not.toMatch(/RESOLVED_SOLICITATION|MATCHED_CANDIDATE|DIRECT_MATCH|host_rules|presentation\.|Potato|FIND-first/);
        expect(text, e.name).not.toMatch(/sam_opportunities|recompete_opportunities|agency_forecasts|institute_sources|usaspending\.awards|recompete_changes|sam_events/);
      }
    }
  });

  it('no ChatGPT-facing string names a tool outside the public catalog (descriptions, titles, params, instructions, server info)', () => {
    const hits: string[] = [];
    for (const e of chatgptRegistrationList()) {
      for (const t of foreignToolsIn(`${e.title}\n${e.description}`)) hits.push(`${e.name}: ${t}`);
      for (const [p, schema] of Object.entries(e.inputSchema)) {
        for (const t of foreignToolsIn(descOf(schema) ?? '')) hits.push(`${e.name}.${p}: ${t}`);
      }
    }
    for (const t of foreignToolsIn(CHATGPT_SERVER_INSTRUCTIONS)) hits.push(`instructions: ${t}`);
    for (const t of foreignToolsIn(String(CHATGPT_SERVER_INFO.description ?? ''))) hits.push(`serverInfo: ${t}`);
    expect(hits).toEqual([]);
    // the guard really sees a hidden name
    expect(foreignToolsIn('then run export_proposal')).toEqual(['export_proposal']);
  });

  it('commerce guard really catches the wording it is meant to catch', () => {
    for (const bad of ['Credits: 5', 'costs 10 credits', 'no per-call cost', 'Top up at getmindy.ai/mcp', 'upgrade to Mindy Pro', 'purchase more']) {
      expect(leakHits(bad), bad).not.toEqual([]);
    }
  });

  it('overlapping tools each state a distinct intent', () => {
    const d = (n: string) => CHATGPT_TOOL_COPY[n].description;
    // documents vs lookup vs incumbent
    expect(d('get_solicitation_documents')).toMatch(/^Read the full text and attachments of one federal solicitation/);
    expect(d('lookup_solicitation')).toMatch(/get_solicitation_documents/);
    expect(d('get_solicitation_incumbent')).toMatch(/get_solicitation_documents/);
    // capable contractors vs profile vs market depth vs capability match
    expect(d('find_capable_contractors')).toMatch(/^Who could compete for, or team on, work in a market\?/);
    expect(d('find_capable_contractors')).toMatch(/get_contractor_profile/);
    expect(d('get_contractor_profile')).toMatch(/one company/);
    expect(d('get_contractor_profile')).toMatch(/find_capable_contractors/);
    expect(d('assess_market_depth')).toMatch(/Rule of Two/);
    expect(d('assess_market_depth')).toMatch(/find_capable_contractors/);
    expect(d('capability_market_match')).toMatch(/find_capable_contractors or assess_market_depth/);
    // the two contractor rankings point at each other
    expect(d('search_contractors')).toMatch(/find_capable_contractors/);
    expect(d('search_sam_opportunities')).toMatch(/find_opportunities/);
  });

  it('resolves the lookup vs incumbent routing conflict explicitly', () => {
    expect(CHATGPT_TOOL_COPY.lookup_solicitation.description).toMatch(/identify one specific/i);
    expect(CHATGPT_TOOL_COPY.lookup_solicitation.description).toMatch(/get_solicitation_incumbent/);
    expect(CHATGPT_TOOL_COPY.get_solicitation_incumbent.description).toMatch(/^Who currently holds the contract behind a solicitation/);
  });

  it('write and drafting tools say so, and say to confirm first', () => {
    const d = (n: string) => CHATGPT_TOOL_COPY[n].description;
    expect(d('save_past_performance')).toMatch(/confirm_real/);
    expect(d('save_past_performance')).toMatch(/never invent/i);
    expect(d('delete_market_schedule')).toMatch(/Permanently delete/);
    expect(d('delete_market_schedule')).toMatch(/confirm with the user/i);
    expect(d('schedule_market_search')).toMatch(/Confirm the filters and cadence with the user/);
    expect(d('draft_proposal')).toMatch(/DRAFT/);
    expect(d('draft_proposal')).toMatch(/not saved/);
    expect(d('draft_proposal_section')).toMatch(/not saved/);
    expect(d('generate_market_report')).toMatch(/anyone with the link/);
  });

  it('get_balance copy states the plain facts and no commerce', () => {
    const e = chatgptRegistrationList().find((x) => x.name === 'get_balance')!;
    expect(e.description).toMatch(/balance/);
    expect(e.description).toMatch(/Nothing is charged/);
    expect(leakHits(e.description)).toEqual([]);
  });
});

describe('annotations', () => {
  const ann = JSON.parse(readFileSync(join(process.cwd(), 'docs/chatgpt-plugin/annotations.json'), 'utf8')) as {
    tools: Record<string, Record<string, [boolean, string]>>;
  };
  const byName = () => new Map(chatgptRegistrationList().map((e) => [e.name, e.annotations]));

  /** The tools that save, change, delete, publish or draft something, and how. */
  const EFFECTS: Record<string, { destructive: boolean; idempotent: boolean }> = {
    save_past_performance: { destructive: false, idempotent: false },
    schedule_market_search: { destructive: false, idempotent: true },
    update_market_schedule: { destructive: false, idempotent: true },
    delete_market_schedule: { destructive: true, idempotent: true },
    generate_market_report: { destructive: false, idempotent: false },
    draft_proposal: { destructive: false, idempotent: false },
    draft_proposal_section: { destructive: false, idempotent: false },
  };

  it('write, delete and drafting tools are NOT read-only; only delete_market_schedule is destructive', () => {
    const a = byName();
    for (const [name, want] of Object.entries(EFFECTS)) {
      expect(a.get(name), name).toMatchObject({ readOnlyHint: false, destructiveHint: want.destructive, idempotentHint: want.idempotent });
    }
    expect(a.get('delete_market_schedule')!.destructiveHint).toBe(true);
    expect([...a].filter(([, h]) => h.destructiveHint).map(([n]) => n)).toEqual(['delete_market_schedule']);
  });

  it('every other tool is read-only, non-destructive, idempotent and titled', () => {
    for (const e of chatgptRegistrationList()) {
      expect(e.annotations.title).toBe(e.title);
      expect(typeof e.annotations.openWorldHint).toBe('boolean');
      if (EFFECTS[e.name]) continue;
      expect(e.annotations, e.name).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true });
    }
  });

  it('is never less restrictive than the registry (fail closed): a registry write can never be read-only here', () => {
    const registry = new Map(mcpRegistrationList().map((e) => [e.name, e.annotations]));
    for (const [name, mine] of byName()) {
      const theirs = registry.get(name)!;
      if (theirs.readOnlyHint === false) expect(mine.readOnlyHint, name).toBe(false);
      if (theirs.destructiveHint === true) expect(mine.destructiveHint, name).toBe(true);
      if (toolWriteKind(name)) expect(mine.readOnlyHint, name).toBe(false);
      if (toolWriteKind(name) === 'destructive') expect(mine.destructiveHint, name).toBe(true);
    }
  });

  it('a copy entry that would weaken a registry write throws instead of shipping', () => {
    const copy = { title: 'T', description: 'd', openWorldHint: true };
    expect(() => chatgptAnnotations('x', copy, { readOnlyHint: false, destructiveHint: false })).toThrow(/write in the registry/);
    expect(() => chatgptAnnotations('x', { ...copy, effect: { kind: 'additive', idempotent: true } }, { readOnlyHint: false, destructiveHint: true }))
      .toThrow(/destructive in the registry/);
    expect(chatgptAnnotations('x', copy, { readOnlyHint: true })).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  });

  it('openWorldHint follows the implementation (live external call vs Mindy-owned data only)', () => {
    const ow = Object.fromEntries([...byName()].map(([n, h]) => [n, h.openWorldHint]));
    // stored / Mindy-owned
    for (const n of ['get_legislation_status', 'find_capable_contractors', 'assess_market_depth', 'search_sam_opportunities',
      'get_agency_forecasts', 'list_market_schedules', 'get_company_profile', 'delete_market_schedule', 'get_balance',
      'scan_proposal_compliance', 'evaluate_bid_decision', 'lookup_federal_osbp', 'get_federal_event_series']) {
      expect(ow[n], n).toBe(false);
    }
    // live external call (SAM.gov, USASpending, USAJobs, GSA CALC, a model API, a public link)
    for (const n of ['get_solicitation_documents', 'get_pricing_intel', 'get_award_detail', 'search_govcon_jobs', 'draft_proposal',
      'referee_proposal_compliance', 'generate_market_report', 'save_past_performance', 'schedule_market_search']) {
      expect(ow[n], n).toBe(true);
    }
  });

  it('docs/chatgpt-plugin/annotations.json agrees with the module for EVERY public tool, with a justification per hint', () => {
    expect(Object.keys(ann.tools).sort()).toEqual([...PUBLIC].sort());
    for (const e of chatgptRegistrationList()) {
      const row = ann.tools[e.name];
      for (const hint of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'] as const) {
        expect(row[hint][0], `${e.name}.${hint}`).toBe(e.annotations[hint]);
        expect(row[hint][1].length, `${e.name}.${hint}`).toBeGreaterThan(10);
      }
    }
  });
});

describe('server instructions + identity', () => {
  it('key guidance sits in the first 512 chars and is commerce-free', () => {
    const head = CHATGPT_SERVER_INSTRUCTIONS.slice(0, 512);
    expect(head).toMatch(/find_opportunities/);
    expect(head).toMatch(/lookup_solicitation/);
    expect(head).toMatch(/get_solicitation_incumbent/);
    expect(head).toMatch(/get_legislation_status/);
    expect(head).toMatch(/not zero/i);
    expect(bannedHits(CHATGPT_SERVER_INSTRUCTIONS)).toEqual([]);
    expect(CHATGPT_SERVER_INSTRUCTIONS).not.toMatch(/credit|Potato|first value|journey/i);
  });

  it('references only public tools, never a hidden one, and keeps the no-fabrication rules', () => {
    expect(foreignToolsIn(CHATGPT_SERVER_INSTRUCTIONS)).toEqual([]);
    for (const t of ALL_TOOL_NAMES) {
      if (new RegExp(`\\b${t}\\b`).test(CHATGPT_SERVER_INSTRUCTIONS)) expect(PUBLIC, t).toContain(t);
    }
    expect(CHATGPT_SERVER_INSTRUCTIONS).toMatch(/not bill text/i);
    expect(CHATGPT_SERVER_INSTRUCTIONS).toMatch(/never invent/i);
  });

  it('covers the account tools: confirm before saving/changing/deleting, never pass an email, drafts are drafts', () => {
    for (const n of ['get_company_profile', 'save_past_performance', 'schedule_market_search', 'list_market_schedules',
      'update_market_schedule', 'delete_market_schedule', 'generate_market_report', 'draft_proposal', 'draft_proposal_section', 'get_balance']) {
      expect(CHATGPT_SERVER_INSTRUCTIONS, n).toContain(n);
    }
    expect(CHATGPT_SERVER_INSTRUCTIONS).toMatch(/wait for the user's yes/);
    expect(CHATGPT_SERVER_INSTRUCTIONS).toMatch(/Never pass an email address/);
    expect(CHATGPT_SERVER_INSTRUCTIONS).toMatch(/never present a draft as ready to submit/);
  });

  it('does not describe the surface as a fixed 15-tool subset anywhere', () => {
    const all = [CHATGPT_SERVER_INSTRUCTIONS, String(CHATGPT_SERVER_INFO.description)].join('\n');
    expect(all).not.toMatch(/\b15\b|fifteen|subset/i);
  });

  it('websiteUrl is the product site, not the MCP console', () => {
    expect(CHATGPT_SERVER_INFO.websiteUrl).toBe('https://getmindy.ai');
  });
});

describe('projection — real captured outputs', () => {
  it('find_opportunities: drops internals, keeps grounding + presentation + identifiers', () => {
    const raw = load('find_opportunities');
    const p = projectChatgptResult('find_opportunities', raw);
    const keys = allKeys(p);

    // _meta: allowlist only
    const meta = p._meta as Record<string, unknown>;
    expect(meta.grounded).toBe(true);
    expect(meta.degraded).toBe(false);
    expect(meta.watch_coverage).toBeDefined();
    expect(meta.find_shape).toBeDefined();
    for (const k of ['composition', 'discovery', 'credits', 'billing_outcome']) expect(meta).not.toHaveProperty(k);

    // ranking internals gone
    expect((p.query_summary as Record<string, unknown>).interpreted_as).toBeUndefined();
    const mi = p.market_interpretation as Record<string, Record<string, unknown>>;
    expect(mi.retrieval_plan).toBeUndefined();
    expect(mi.truth.records).toBeUndefined();
    expect(mi.buyer?.needles).toBeUndefined();
    expect(mi.truth.what_was_requested).toBeDefined();
    expect(mi.truth.what_was_consumed).toBeDefined();
    expect(mi.truth.what_remains_unsupported).toBeDefined();
    expect(keys.has('allowed_handoffs')).toBe(false);
    for (const h of Object.values(p.horizons as Record<string, Record<string, unknown>>)) {
      for (const tag of (h.filters_consumed as string[]) ?? []) {
        expect(tag).not.toMatch(/canonical_discovery|^rank→|_via=|^eligibility:/);
      }
      expect(h.filters_unsupported).toBeDefined();
    }
    // presentation kept; host rules never steer to a tool that is not public here (or to `_next`)
    expect(p.presentation_note).toBe(raw.presentation_note);
    const pres = p.presentation as { host_rules: string[]; sections: unknown };
    expect(pres.sections).toBeDefined();
    for (const rule of pres.host_rules) {
      expect(rule).not.toMatch(/_next/);
      expect(foreignToolsIn(rule)).toEqual([]);
    }
    // _next: offers for absent tools dropped, no credits anywhere
    for (const n of (p._next as Record<string, unknown>[]) ?? []) {
      expect(n).not.toHaveProperty('credits');
      if (n.tool) expect(PUBLIC).toContain(n.tool);
    }
    // public-record identifiers survive
    const open = (p.horizons as Record<string, { items: Record<string, unknown>[] }>).open_now.items;
    expect(open.length).toBeGreaterThan(0);
    expect(open[0].notice_id).toBeTruthy();
    expect(String(open[0].sam_url)).toMatch(/sam\.gov/);
  });

  it('lookup_solicitation: drops diagnostics, keeps candidate_count + items', () => {
    const raw = load('lookup_solicitation');
    const p = projectChatgptResult('lookup_solicitation', raw);
    const meta = p._meta as Record<string, unknown>;
    expect(meta.grounded).toBe(true);
    expect(meta.candidate_count).toBe((raw._meta as Record<string, unknown>).candidate_count);
    for (const k of ['collapsed_count', 'history_matches', 'corpus_matches', 'rows_before_collapse', 'db_ms', 'sow_text_used', 'external_api']) {
      expect(meta).not.toHaveProperty(k);
    }
    expect((p.items as unknown[]).length).toBe((raw.items as unknown[]).length);
    expect((p.items as Record<string, unknown>[])[0].notice_id).toBeTruthy();
  });

  it('get_legislation_status: keeps every grounding key it emits', () => {
    const raw = load('get_legislation_status');
    const p = projectChatgptResult('get_legislation_status', raw);
    expect(p._meta).toEqual(raw._meta); // grounded, degraded, source_count, as_of, resolution_kind
    expect(p.documents).toEqual(raw.documents);
    expect(p.limitations).toEqual(raw.limitations);
  });

  it('does not mutate the tool result', () => {
    const raw = load('find_opportunities');
    const before = JSON.stringify(raw);
    projectChatgptResult('find_opportunities', raw);
    expect(JSON.stringify(raw)).toBe(before);
  });
});

describe('projection — shape fixtures for the other tools', () => {
  it('capability_market_match: keeps sections/anchor/evidence, drops elapsed_ms + competitor_derivation', () => {
    const raw = {
      subject: 'Acme', keywords: ['drones'], market: null, buyer_vocabulary: [], competitors: [], upcoming_forecasts: [], recompete_opportunities: [],
      _meta: {
        grounded: true, degraded: false, sections_omitted: ['competitors'], anchor_verified: true, anchor_confidence: 'high', lead_keyword: 'drones',
        lead_naics: '336411', tam_verified: true, competitor_derivation: { method: 'psc_pin' }, evidence: { identity: 'none', sources: [] },
        sections: { keywords: { shown: 1, available: 1 } }, elapsed_ms: 31234, note: 'Core market returned within budget',
      },
    };
    const p = projectChatgptResult('capability_market_match', raw);
    const meta = p._meta as Record<string, unknown>;
    expect(meta).toMatchObject({ grounded: true, degraded: false, sections_omitted: ['competitors'], anchor_verified: true, tam_verified: true });
    expect(meta).not.toHaveProperty('elapsed_ms');
    expect(meta).not.toHaveProperty('competitor_derivation');
  });

  it('get_solicitation_incumbent: drops match-scoring internals, keeps confidence + links', () => {
    const award = { awardId: 'W91', recipientName: 'X Corp', ceiling: 1e6, usaSpendingUrl: 'https://www.usaspending.gov/award/CONT_AWD_X', matchConfidence: 'medium', matchScore: 71, distinctiveHits: ['a'], workHits: 2, locationHits: 1, noticeSector: 'x', awardSector: 'y', incumbent_certainty: 'likely' };
    const raw = {
      queried: {}, notice: { notice_id: 'n1', ui_link: 'https://sam.gov/opp/n1/view', source: 'cache' }, incumbent: award, prior_awards: [award], summary: 'X',
      _meta: { grounded_notice: true, grounded_incumbent: true, degraded: false, notice_source: 'cache', incumbent_certainty: 'likely', status: 'active' },
      _ai_hint: { summary: 'at what price' },
    };
    const p = projectChatgptResult('get_solicitation_incumbent', raw);
    const inc = p.incumbent as Record<string, unknown>;
    expect(inc.matchConfidence).toBe('medium');
    expect(inc.usaSpendingUrl).toMatch(/usaspending\.gov/);
    for (const k of ['matchScore', 'distinctiveHits', 'workHits', 'locationHits']) expect(inc).not.toHaveProperty(k);
    expect((p.prior_awards as Record<string, unknown>[])[0]).not.toHaveProperty('matchScore');
    expect(p._meta).toEqual({ grounded_notice: true, grounded_incumbent: true, degraded: false, incumbent_certainty: 'likely', status: 'active' });
    expect(p).not.toHaveProperty('_ai_hint');
  });

  it('search_past_contracts: drops requests_fired, keeps field_status + state_scope', () => {
    const raw = { awards: [{ awardId: 'A', usaSpendingUrl: 'https://www.usaspending.gov/award/A' }], _meta: { grounded: true, degraded: false, count: 1, total: 1, state_scope: 'pop', requests_fired: 2, field_status: { naics: 'ok' } } };
    const p = projectChatgptResult('search_past_contracts', raw);
    expect(p._meta).toEqual({ grounded: true, degraded: false, count: 1, total: 1, state_scope: 'pop', field_status: { naics: 'ok' } });
  });

  it('lookup_sam_entity: registration_as_of and the dated-expiry host rule both reach ChatGPT (sam-expiry-as-of-date)', () => {
    const raw = {
      entity: { ueiSAM: 'ABC123DEF456', registrationStatus: 'Active', registrationExpirationDate: '2032-01-15', daysUntilExpiration: 40 },
      host_rules: ['When you state the SAM registration expiry or days left, say it is per Mindy\'s copy of SAM.gov as of _meta.registration_as_of.'],
      _meta: { grounded: true, degraded: false, mode: 'uei', source: 'local_registry', as_of: '2031-11-20T00:00:00Z', registration_as_of: '2031-11-20T00:00:00Z', lookup_status: 'found', timing_ms: 12 },
    };
    const p = projectChatgptResult('lookup_sam_entity', raw);
    expect((p._meta as Record<string, unknown>).registration_as_of).toBe('2031-11-20T00:00:00Z');
    expect(p.host_rules).toEqual(raw.host_rules);
    expect(p._meta).not.toHaveProperty('timing_ms');
    // Unknown stays null on ChatGPT too, so the host says "date of Mindy's copy unknown".
    const unknown = projectChatgptResult('lookup_sam_entity', { ...raw, _meta: { ...raw._meta, registration_as_of: null } });
    expect(unknown._meta).toHaveProperty('registration_as_of', null);
  });

  it('get_solicitation_documents: the continuation token and scope_document reach ChatGPT unchanged (blocker #2)', () => {
    const raw = load('get_solicitation_documents');
    const withToken = {
      ...raw,
      next_page: { ...(raw.next_page as Record<string, unknown>), continuation: 'tok.sig' },
      scope_document: { status: 'not_found', files: [], note: 'No statement of work, PWS or SOO was found.' },
    };
    const p = projectChatgptResult('get_solicitation_documents', withToken);
    expect((p.next_page as { continuation?: string }).continuation).toBe('tok.sig');
    expect(p.scope_document).toEqual(withToken.scope_document);
  });

  it('get_solicitation_documents (real capture): keeps the paging contract + completeness, drops the cache-path label', () => {
    const raw = load('get_solicitation_documents');
    const p = projectChatgptResult('get_solicitation_documents', raw);
    const rawMeta = raw._meta as Record<string, unknown>;
    expect(rawMeta.source).toBe('cache');
    const { source: _s, ...expected } = rawMeta;
    void _s;
    expect(p._meta).toEqual(expected);
    expect(p._meta).not.toHaveProperty('source');
    expect(p._meta).toMatchObject({ grounded: true, coverage_complete: false, signed_url_ttl_seconds: 3600, retrieval_limitation: null });
    // the paging continuation survives verbatim — ChatGPT must be able to read the rest
    expect(p.next_page).toEqual(raw.next_page);
    expect((p.next_page as { document_ids: string[] }).document_ids.length).toBeGreaterThan(0);
    expect(p.coverage).toEqual(raw.coverage);
    expect(p.documents).toEqual(raw.documents);
    for (const d of p.documents as Record<string, unknown>[]) expect(String(d.download_url)).toMatch(/^https:\/\/sam\.gov\//);
  });

  it('find_capable_contractors (real capture, no tool _meta): grounding derived from ok/count only', () => {
    const raw = load('find_capable_contractors');
    const p = projectChatgptResult('find_capable_contractors', raw);
    expect(p._meta).toEqual({ grounded: true, degraded: false });
    expect(p.items).toEqual(raw.items);
    expect(p.total).toBe(raw.total);
    expect(projectChatgptResult('find_capable_contractors', { ok: true, count: 0, items: [], note: 'No contractors found for NAICS 999999.' })._meta)
      .toEqual({ grounded: false, degraded: false });
    expect(projectChatgptResult('find_capable_contractors', { ok: false, error: 'rate_limited', note: 'x', count: 0, items: [] })._meta)
      .toEqual({ grounded: false, degraded: true });
    expect(projectChatgptResult('find_capable_contractors', { ok: false, error: 'naics_or_psc_required', count: 0, items: [] })._meta)
      .toEqual({ grounded: false, degraded: false, validation_error: 'naics_or_psc_required' });
  });

  it('assess_market_depth: keeps every grounding/coverage key it emits', () => {
    // Shape from src/mcp/tools/market-depth.ts (a live call writes the KV result cache, so
    // this is built from the code, not captured). Firm details are placeholders.
    const meta = { grounded: true, degraded: false, market_depth: 41, capable_depth: 12, rule_of_two_met: true, businesses_returned: 15, businesses_available: 200 };
    const raw = {
      queried: { naics: '238220', state: 'AZ' }, market_depth: 41, capable_depth: 12, eligible_population: 310, matching_uei_count: 120,
      sample_size: 200, sample_coverage: 0.65, rule_of_two_determination: 'met', rule_of_two_conclusive: true, rule_of_two_met: true,
      counts: { active_performer: 7, capable: 5, emerging: 29 }, registered_only_count: 159,
      businesses: [{ uei: 'UEI000000001', legalBusinessName: 'Example HVAC LLC', pocName: '[redacted]', tier: 'active_performer' }],
      data_as_of: '2026-10-01', caveats: ['Set-aside eligibility uses SAM certifications.'], _meta: meta,
    };
    const p = projectChatgptResult('assess_market_depth', raw);
    expect(p._meta).toEqual(meta);
    expect(p.rule_of_two_determination).toBe('met');
    expect(p.sample_coverage).toBe(0.65);
  });

  it('get_contractor_profile (no tool _meta): grounding derived from its own resolution fields only', () => {
    expect(projectChatgptResult('get_contractor_profile', { ok: true, found: true, resolution: 'unique' })._meta).toEqual({ grounded: true, degraded: false });
    expect(projectChatgptResult('get_contractor_profile', { ok: true, found: false, resolution: 'ambiguous' })._meta).toEqual({ grounded: false, degraded: false });
    expect(projectChatgptResult('get_contractor_profile', { ok: false, found: false, resolution: 'lookup_failed' })._meta).toEqual({ grounded: false, degraded: true });
  });

  it('strips commerce keys at any depth and allowlists nested _meta', () => {
    const p = projectChatgptResult('search_grants', {
      grants: [{ url: 'https://www.grants.gov/x', _meta: { grounded: true, from_cache: true } }],
      continue_url: 'https://getmindy.ai/mcp/continue?attempt=1',
      nested: { attempt_id: 'a1', continuation_available: true, ok: 1 },
      _meta: { grounded: true, degraded: false, credits: { charged: 5, remaining: 10 }, elapsed_ms: 4 },
    });
    expect(p).not.toHaveProperty('continue_url');
    expect(p.nested).toEqual({ ok: 1 });
    expect((p.grants as Record<string, unknown>[])[0]._meta).toEqual({ grounded: true });
    expect(p._meta).toEqual({ grounded: true, degraded: false });
  });

  it('every documented-denied key is outside the allowlist', () => {
    for (const k of CHATGPT_META_DENY_DOCUMENTED) expect(CHATGPT_META_ALLOW.has(k)).toBe(false);
  });

  it('no projected fixture carries a denied _meta key anywhere', () => {
    for (const f of ['find_opportunities', 'lookup_solicitation', 'get_legislation_status', 'get_solicitation_documents', 'find_capable_contractors']) {
      const p = projectChatgptResult(f, load(f));
      for (const m of metaObjects(p)) for (const k of Object.keys(m)) expect(CHATGPT_META_ALLOW.has(k)).toBe(true);
      expect(JSON.stringify(p)).not.toMatch(/getmindy\.ai\/mcp|continue_url|"credits"/);
    }
  });
});

describe('projection — the live route\'s real _meta shape (annotateResultContract + annotateIgnoredParams)', () => {
  /** What the route hands the projection: the tool result, then the contract, then ignored parameters. */
  const asRouteSees = (tool: string, raw: Record<string, unknown>, params: Record<string, unknown> = {}) => {
    const ignored = [{ name: 'userEmail', did_you_mean: null }];
    const def = listMcpTools().find((t) => (t as { function: { name: string } }).function.name === tool) as
      | { function: { parameters?: Parameters<typeof annotateResultContract>[2] } }
      | undefined;
    const withContract = annotateResultContract(structuredClone(raw), params, def?.function.parameters);
    return projectChatgptResult(tool, annotateIgnoredParams(withContract as Record<string, unknown>, ignored));
  };

  it('get_balance: grounded/degraded are derived even though the route already set _meta; ignored_parameters survive', () => {
    const raw = { account: 'buyer@example.com', account_hint: 'If this is not the Mindy account you expected: …API key…', balance: 42 };
    const sent = annotateResultContract(structuredClone(raw), {}, undefined) as Record<string, unknown>;
    expect(sent._meta, 'precondition: the contract wrapper really sets _meta before projection').toBeTruthy();
    expect((sent._meta as Record<string, unknown>).grounded).toBeUndefined();

    const p = asRouteSees('get_balance', raw);
    expect(p._meta).toMatchObject({ grounded: true, degraded: false, ignored_parameters: [{ name: 'userEmail', did_you_mean: null }] });
    expect(p.balance).toBe(42);
  });

  it('get_balance: an unreadable balance is degraded, never grounded, never zero', () => {
    const p = asRouteSees('get_balance', { account: 'buyer@example.com', balance: 'unknown' });
    expect(p._meta).toMatchObject({ grounded: false, degraded: true });
    expect(p.balance).toBe('unknown');
  });

  it('search_agency_opps_by_office: _meta.ignored_dodaac survives projection, so ChatGPT can say the office code was not applied', () => {
    const raw = {
      opportunities: [],
      dodaacs: [],
      _meta: {
        grounded: false, degraded: false, anchor: 'department', dodaac_count: 0, count: 0, total: 0,
        ignored_dodaac: { value: 'Oregon', note: '"Oregon" is not a valid office code, so it was not applied.' },
        credits: 5, billing_outcome: 'billable_empty',
      },
    };
    const p = asRouteSees('search_agency_opps_by_office', raw);
    const meta = p._meta as Record<string, unknown>;
    expect(meta.ignored_dodaac).toEqual({ value: 'Oregon', note: '"Oregon" is not a valid office code, so it was not applied.' });
    expect(meta).not.toHaveProperty('credits');
    expect(meta).not.toHaveProperty('billing_outcome');
    expect(CHATGPT_META_ALLOW.has('ignored_dodaac')).toBe(true);
  });

  it('get_contractor_profile and find_capable_contractors also derive grounding behind a route-set _meta', () => {
    expect(asRouteSees('get_contractor_profile', { ok: true, found: true, resolution: 'unique' })._meta).toMatchObject({ grounded: true, degraded: false });
    expect(asRouteSees('find_capable_contractors', { ok: true, count: 3, items: [{}, {}, {}] })._meta).toMatchObject({ grounded: true, degraded: false });
    expect(asRouteSees('find_capable_contractors', { ok: false, error: 'naics_or_psc_required', count: 0, items: [] })._meta)
      .toMatchObject({ grounded: false, degraded: false, validation_error: 'naics_or_psc_required' });
  });

  it('a tool that sets its own boolean grounded keeps it (not overwritten by the derivation)', () => {
    const p = projectChatgptResult('get_balance', { balance: 5, _meta: { grounded: false, degraded: true, result_state: 'results', ignored_args: [] } });
    expect(p._meta).toEqual({ grounded: false, degraded: true });
  });

  it('get_balance: reconnect hint is reworded (no API-key wording) and the balance is untouched', () => {
    const p = asRouteSees('get_balance', {
      account: 'buyer@example.com',
      account_hint: 'If this is not the Mindy account you expected: in an AI app, disconnect and reconnect Mindy in its connector settings while signed into the right Mindy account; with an API key, use a key issued to that account.',
      balance: 120,
    });
    expect(p.account_hint).toBe("If this is not the Mindy account you expected, disconnect and reconnect Mindy in the app's settings while signed in to the right Mindy account.");
    expect(String(p.account_hint)).not.toMatch(/API key/i);
    expect(p.balance).toBe(120);
    expect(p.account).toBe('buyer@example.com');
    // no hint on the result: nothing is invented
    expect(projectChatgptResult('get_balance', { balance: 1 })).not.toHaveProperty('account_hint');
  });
});

describe('projection — incumbent scoring internals never reach ChatGPT', () => {
  const award = { awardId: 'W91', recipientName: 'X Corp', usaSpendingUrl: 'https://www.usaspending.gov/award/CONT_AWD_X', matchConfidence: 'medium', matchScore: 71, distinctiveHits: ['a'], workHits: 2, locationHits: 1, noticeSector: 'x', awardSector: 'y' };
  const INTERNALS = ['matchScore', 'distinctiveHits', 'workHits', 'locationHits', 'noticeSector', 'awardSector'];

  it('build_pursuit_dossier: the embedded incumbent and prior_awards are stripped like get_solicitation_incumbent', () => {
    const raw = {
      subject: 'X', opportunity: { notice_id: 'n1' }, incumbent: { ...award }, incumbent_financials: null,
      prior_awards: [{ ...award }, { ...award, awardId: 'W92' }], competition: null, price_to_win: null,
      buying_office_contacts: [], documents: null, next_step: 'x',
      _meta: { grounded: true, degraded: false, grounded_incumbent: true },
    };
    const p = projectChatgptResult('build_pursuit_dossier', raw);
    const inc = p.incumbent as Record<string, unknown>;
    expect(inc.matchConfidence).toBe('medium');
    expect(inc.usaSpendingUrl).toMatch(/usaspending\.gov/);
    for (const k of INTERNALS) expect(inc, k).not.toHaveProperty(k);
    const prior = p.prior_awards as Record<string, unknown>[];
    expect(prior).toHaveLength(2);
    for (const a of prior) for (const k of INTERNALS) expect(a, k).not.toHaveProperty(k);
    expect(prior[1].awardId).toBe('W92');
    // the input is not mutated
    expect(raw.incumbent).toHaveProperty('matchScore');
    expect(p._meta).toEqual({ grounded: true, degraded: false, grounded_incumbent: true });
  });

  it('a null incumbent and empty prior_awards pass through', () => {
    const p = projectChatgptResult('build_pursuit_dossier', { subject: 's', incumbent: null, prior_awards: [], _meta: { grounded: false, degraded: false } });
    expect(p.incumbent).toBeNull();
    expect(p.prior_awards).toEqual([]);
  });
});

describe('neutral refusals', () => {
  const cases: { code: string; required?: number; available?: number }[] = [
    { code: 'insufficient_credits', required: 50, available: 45 },
    { code: 'team_pool_insufficient_credits', required: 10, available: 3 },
    { code: 'requires_pro' },
    { code: 'requires_paid_credits' },
    { code: 'rate_limited' },
    { code: 'billing_account_unresolved' },
  ];
  for (const c of cases) {
    it(`${c.code}: neutral copy, non-error, no commerce fields`, () => {
      const r = chatgptToolResultFromMeteredError('capability_market_match', { code: c.code, message: 'Top up → getmindy.ai/mcp ($49)' }, {
        requiredCredits: c.required ?? null,
        availableCredits: c.available ?? null,
      });
      expect(r.isError).toBe(false);
      const all = r.content.map((b) => b.text).join('\n') + JSON.stringify(r.structuredContent);
      expect(bannedHits(all)).toEqual([]);
      expect(all).not.toMatch(/ask your (team )?owner|adding credits/i);
      expect(r.structuredContent).not.toHaveProperty('continue_url');
      expect(r.structuredContent).not.toHaveProperty('continuation_available');
      expect(r.structuredContent).toMatchObject({ retryable: false, tool_name: 'capability_market_match' });
      expect(String((r.structuredContent as Record<string, unknown>).message)).toMatch(/Nothing was charged/);
    });
  }

  it('insufficient credits states exactly N needed and M held', () => {
    const r = buildChatgptRefusal({ code: 'insufficient_credits', toolName: 't', requiredCredits: 50, availableCredits: 45 });
    expect(r.message).toBe('This request needs 50 credits and the account has 45. Nothing was charged. Account credits are managed outside this chat.');
    expect(r.credits_needed).toBe(5);
  });

  it('prefers the metering layer\'s structured numbers over the fallback', () => {
    const r = chatgptToolResultFromMeteredError('t', { code: 'insufficient_credits', message: 'x', commercial: { required_credits: 50, available_credits: 12 } }, { requiredCredits: 5, availableCredits: 0 });
    expect(r.structuredContent).toMatchObject({ required_credits: 50, available_credits: 12 });
  });

  it('a genuine tool failure stays an error, without commerce', () => {
    const r = chatgptToolResultFromMeteredError('t', { code: 'tool_error', message: 'upstream timeout' }, { requiredCredits: 5, availableCredits: 10 });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toBe('tool_error: upstream timeout');
  });

  it('covers every refusal code the metering layer can return', () => {
    expect([...CHATGPT_REFUSAL_CODES].sort()).toEqual(cases.map((c) => c.code).sort());
  });
});
