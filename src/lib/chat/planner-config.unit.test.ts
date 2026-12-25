import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { anthropicSystemText, anthropicSystemBlocks, anthropicThinksByDefault, resolveAnswerPrimary, resolveAnswerChain, resolvePlannerReasoningEffort, resolveClaudeEffort, resolvePlannerChain, anthropicSupportsForcedToolChoice, spendCeilingCoversStandard } from './planner-config';

const KEYS = { OPENAI_API_KEY: 'o', ANTHROPIC_API_KEY: 'a' };

describe('resolvePlannerChain', () => {
  it('defaults to gpt-6-luna (gpt-4o retired 2026-12-25) and makes no Anthropic call even when CHAT_CLAUDE_MODEL is set (prod today)', () => {
    const chain = resolvePlannerChain({ ...KEYS, CHAT_CLAUDE_MODEL: 'claude-sonnet-5' }, { overBudget: false });
    expect(chain).toEqual([{ provider: 'openai', model: 'gpt-6-luna' }]);
  });

  it('runs Claude only behind CHAT_CLAUDE_ENABLED=true', () => {
    const chain = resolvePlannerChain({ ...KEYS, CHAT_CLAUDE_ENABLED: 'true', CHAT_CLAUDE_MODEL: 'claude-sonnet-5' }, { overBudget: false });
    expect(chain.map((t) => `${t.provider}:${t.model}`)).toEqual(['anthropic:claude-sonnet-5', 'openai:gpt-6-luna']);
  });

  // Eric 2026-12-24 (replaces 2026-11-25 "not downgraded by default"): past the monthly ceiling an account never runs
  // on Claude, lever or not; without Claude the old rule stands (only CHAT_BUDGET_DOWNGRADE=true downgrades).
  it('past the monthly ceiling, Claude is never the planner: the cheaper OpenAI model plans, even without the downgrade lever', () => {
    const chain = resolvePlannerChain({ ...KEYS, CHAT_CLAUDE_ENABLED: 'true', CHAT_CLAUDE_MODEL: 'claude-opus-5-5' }, { overBudget: true });
    expect(chain.map((t) => `${t.provider}:${t.model}`)).toEqual(['openai:gpt-6-luna']);
    expect(resolveAnswerPrimary({ ...KEYS, CHAT_CLAUDE_ENABLED: 'true', CHAT_CLAUDE_ANSWER: 'true', CHAT_CLAUDE_MODEL: 'claude-opus-5-5' }, { overBudget: true, openaiModel: 'gpt-4o-mini' })).toEqual({ provider: 'openai', model: 'gpt-4o-mini' });
  });

  it('with Claude off and no lever, an over-budget user keeps the same OpenAI model (unchanged)', () => {
    const chain = resolvePlannerChain({ ...KEYS }, { overBudget: true });
    expect(chain.map((t) => `${t.provider}:${t.model}`)).toEqual(['openai:gpt-6-luna']);
    expect(spendCeilingCoversStandard({})).toBe(false);
    expect(spendCeilingCoversStandard({ CHAT_CLAUDE_ENABLED: 'true' })).toBe(true);
    expect(spendCeilingCoversStandard({ CHAT_BUDGET_DOWNGRADE: 'true' })).toBe(true);
  });

  it('with the downgrade lever on (CHAT_BUDGET_DOWNGRADE=true), over-budget users get the cheaper OpenAI model and never Claude', () => {
    const chain = resolvePlannerChain({ ...KEYS, CHAT_CLAUDE_ENABLED: 'true', CHAT_BUDGET_DOWNGRADE: 'true' }, { overBudget: true });
    expect(chain).toEqual([{ provider: 'openai', model: 'gpt-6-luna' }]);
  });

  it('has no fallback by default (Groq 8B is no longer a tool-round fallback)', () => {
    expect(resolvePlannerChain({ ...KEYS, GROQ_API_KEY: 'g' }, { overBudget: false })).toHaveLength(1);
  });

  it('accepts configured fallbacks only from the compatibility-tested list', () => {
    const chain = resolvePlannerChain({ ...KEYS, CHAT_PLANNER_FALLBACKS: 'openai:gpt-4o-mini, openai:some-untested-model, groq:llama-3.1-8b-instant' }, { overBudget: false });
    expect(chain.map((t) => `${t.provider}:${t.model}`)).toEqual(['openai:gpt-6-luna', 'openai:gpt-4o-mini']);
  });

  it('gpt-6-luna is a compatibility-tested planner fallback (gpt-4o retirement, 2027-01-14)', () => {
    const chain = resolvePlannerChain({ ...KEYS, CHAT_OPENAI_MODEL: 'gpt-6.1-terra', CHAT_PLANNER_FALLBACKS: 'openai:gpt-6-luna' }, { overBudget: false });
    expect(chain.map((t) => `${t.provider}:${t.model}`)).toEqual(['openai:gpt-6.1-terra', 'openai:gpt-6-luna']);
  });

  it('drops a planner whose provider key is missing', () => {
    expect(resolvePlannerChain({ CHAT_CLAUDE_ENABLED: 'true', ANTHROPIC_API_KEY: 'a' }, { overBudget: false }))
      .toEqual([{ provider: 'anthropic', model: 'claude-sonnet-5' }]);
    expect(resolvePlannerChain({}, { overBudget: false })).toEqual([]);
  });

  it('knows which Claude models reject forced tool choice', () => {
    expect(anthropicSupportsForcedToolChoice('claude-sonnet-5')).toBe(true);
    expect(anthropicSupportsForcedToolChoice('claude-sonnet-5-5')).toBe(false);
    expect(anthropicSupportsForcedToolChoice('claude-opus-5-5')).toBe(false);
    // Fable/Mythos 5.2 return a 400 on tool_choice any/tool too: a forced call would fail and gpt-4o would plan the turn.
    expect(anthropicSupportsForcedToolChoice('claude-fable-5-2')).toBe(false);
    expect(anthropicSupportsForcedToolChoice('claude-mythos-5-2')).toBe(false);
  });
});

describe('chat route wiring (source assertions)', () => {
  const route = readFileSync(join(process.cwd(), 'src/app/api/app/chat/route.ts'), 'utf8');
  const code = route.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  it('never dispatches tools directly: only through the chat tool executor', () => {
    expect(code).not.toMatch(/\brunMcpTool\s*\(/);
    expect(code).not.toMatch(/from '@\/lib\/mcp\/tool-registry'/);
    expect(code).toMatch(/createChatToolExecutor\(/);
    expect(code).toMatch(/executor\.offeredToolDefs\(\)/);
    expect(code).toMatch(/executor\.executeRound\(/);
  });

  it('keeps industry codes out of answer copy unless the user used the word (P2 jargon rule, replace-gpt4o run 2026-12-15)', () => {
    // The VOICE line used to list NAICS as a fine acronym, so a Claude arm cited the profile's NAICS codes on a greeting.
    expect(route).not.toMatch(/Federal acronyms are fine \([^)]*NAICS/);
    expect(route).toMatch(/do not write NAICS, PSC, ATO, CNO, CEMA, CSO, PAE or FCL/);
  });

  it('selects the planner through resolvePlannerChain and records provider events', () => {
    expect(code).toMatch(/resolvePlannerChain\(modelEnv/);
    // modelEnv is process.env unless the preview-only staging selector applies (never on production), or the account is
    // named in the standard-chat model canary (chat-model-canary.ts), which never runs alongside a staging arm.
    expect(code).toMatch(/const canary = staging \? null : chatModelCanary\(process\.env, auth\.email\);/);
    expect(code).toMatch(/turnTrace0\.push\(downgradeEarly \? `\$\{canary\.notice\}:downgraded:\$\{chatModelEarly\}` : canary\.notice\)/);
    expect(code).toMatch(/const modelEnv: Record<string, string \| undefined> = staging \? \{ \.\.\.process\.env, \.\.\.staging\.config\.env \} : canary\?\.env \?\? process\.env;/);
    expect(code).toMatch(/stagingModelConfig\(request\.headers\.get\(STAGING_CONFIG_HEADER\), TRACE_EVENTS\)/);
    expect(code).toMatch(/recordProviderEvent\(/);
    expect(code).not.toMatch(/CHAT_CLAUDE_MODEL \|\| 'claude-sonnet-5'/);
  });

  it('puts today\'s date into the system prompt', () => {
    expect(route).toContain('TODAY: {today}');
    expect(code).toMatch(/\.replace\('\{today\}', today\)/);
  });

  it('flags a truncated answer instead of cutting it silently', () => {
    expect(code).toMatch(/finishReason === 'length'/);
    expect(code).toMatch(/type: 'truncated'/);
  });

  it('applies the private-data provider allow-list to the planner and the answer fallback', () => {
    expect(code).toMatch(/resolved\.filter\(\(t\) => providerApprovedForPrivate\(t\.provider\)\)/);
    // B2: every answer model (primary and fallbacks) passes the same allow-list.
    // The chain is the staging arm's or production's (resolveAnswerPrimary); either way it is filtered.
    expect(code).toMatch(/const answerChain = resolveAnswerChain\(modelEnv, armRoutesAnswer && staging[\s\S]{0,400}?\)\s*\.filter\(\(t\) => \{\s*if \(providerApprovedForPrivate\(t\.provider\)\) return true;/);
  });

  it('streams verification traces only behind ASK_MINDY_TRACE_EVENTS (preview) or an exact trace account', () => {
    expect(code).toMatch(/process\.env\.ASK_MINDY_TRACE_EVENTS === 'true' && process\.env\.VERCEL_ENV !== 'production'/);
    expect(code).toMatch(/const traceTurn = TRACE_EVENTS \|\| traceAccountEnabled\(auth\.authenticated \? auth\.email : null\);/);
    expect(code).toMatch(/if \(traceTurn\) \{/);
    expect(code).not.toMatch(/if \(TRACE_EVENTS\) \{/);
  });

  it('the system prompt does not advertise capabilities chat currently blocks', () => {
    const prompt = route.slice(route.indexOf('const SYSTEM_PROMPT_TEMPLATE'), route.indexOf('{userProfile}'));
    // tool blocked in chat -> phrases that would promise its capability
    const BLOCKED_TOOL_PHRASES: Record<string, RegExp> = {
      search_sbir: /\bSBIR\b|\bSTTR\b/i,
      get_agency_budget_trends: /budget trend/i,
      add_contacts_to_crm: /add (them|contacts) to (your )?CRM/i,
      one_click_proposal: /one[- ]click proposal/i,
      export_proposal: /export (the )?proposal/i,
      delete_market_schedule: /delete (an |your )?(alert|saved search|schedule)/i,
    };
    for (const [tool, re] of Object.entries(BLOCKED_TOOL_PHRASES)) expect(re.test(prompt), tool).toBe(false);
  });

  it('stream close never throws or recurses, and a disconnect stops the provider stream', () => {
    // A7: closeStream is idempotent (the turn watchdog and the normal path may both reach it).
    expect(route).toMatch(/const closeStream = \(\) => \{\n\s+if \(ended\) return;\n\s+ended = true;\n\s+try \{ controller\.close\(\); \} catch \{ clientGone = true; \}/);
    expect(code.match(/controller\.close\(\)/g)).toHaveLength(1); // only inside closeStream
    expect(code).toMatch(/if \(clientGone\) \{ streamCut = true; await reader\.cancel\(\)/);
  });
});


describe('resolveAnswerReasoningEffort (CHAT_ANSWER_REASONING_EFFORT)', () => {
  it('unset = undefined, sent as none (production default unchanged)', async () => {
    const { resolveAnswerReasoningEffort, openAiChatParams } = await import('./planner-config');
    expect(resolveAnswerReasoningEffort({})).toBeUndefined();
    expect(openAiChatParams('gpt-6.1-terra', { temperature: 0.3, maxTokens: 10, reasoningEffort: resolveAnswerReasoningEffort({}) })).toMatchObject({ reasoning_effort: 'none' });
  });
  it('accepts none, low and medium (trimmed, any case); anything else is ignored', async () => {
    const { resolveAnswerReasoningEffort } = await import('./planner-config');
    expect(resolveAnswerReasoningEffort({ CHAT_ANSWER_REASONING_EFFORT: 'low' })).toBe('low');
    expect(resolveAnswerReasoningEffort({ CHAT_ANSWER_REASONING_EFFORT: ' Medium ' })).toBe('medium');
    expect(resolveAnswerReasoningEffort({ CHAT_ANSWER_REASONING_EFFORT: 'none' })).toBe('none');
    for (const v of ['high', 'turbo', '', 'minimal']) expect(resolveAnswerReasoningEffort({ CHAT_ANSWER_REASONING_EFFORT: v })).toBeUndefined();
  });
  it('a non-reasoning model ignores it', async () => {
    const { openAiChatParams } = await import('./planner-config');
    expect(openAiChatParams('gpt-4o', { temperature: 0.3, maxTokens: 10, reasoningEffort: 'low' })).toEqual({ temperature: 0.3, max_tokens: 10 });
  });
});

describe('anthropicSystemText (Neon review 2026-12-13)', () => {
  it('joins every system message in order, so a Claude planner sees the turn notes an OpenAI planner sees', () => {
    const msgs = [
      { role: 'system', content: 'BASE PROMPT' },
      { role: 'user', content: 'Send me new HVAC bids in Texas every week' },
      { role: 'system', content: 'ALERTS on this turn: no alert can be created from this conversation.' },
      { role: 'assistant', content: 'x' },
      { role: 'system', content: 'Round 1 tool results: ...' },
    ];
    expect(anthropicSystemText(msgs)).toBe('BASE PROMPT\n\nALERTS on this turn: no alert can be created from this conversation.\n\nRound 1 tool results: ...');
  });
});

describe('standard chat on Claude in production (Eric 2026-12-22: move standard chat off gpt-4o to Opus)', () => {
  const on = { CHAT_CLAUDE_ENABLED: 'true', CHAT_CLAUDE_ANSWER: 'true', CHAT_CLAUDE_MODEL: 'claude-opus-5-5', ANTHROPIC_API_KEY: 'k', OPENAI_API_KEY: 'o' };

  it('Claude answers only with CHAT_CLAUDE_ANSWER, the Claude planner on and a key; otherwise the OpenAI model answers as before', () => {
    expect(resolveAnswerPrimary(on, { overBudget: false, openaiModel: 'gpt-4o' })).toEqual({ provider: 'anthropic', model: 'claude-opus-5-5' });
    expect(resolveAnswerPrimary({ ...on, CHAT_CLAUDE_ANSWER: undefined }, { overBudget: false, openaiModel: 'gpt-4o' })).toEqual({ provider: 'openai', model: 'gpt-4o' });
    // The canary pins CHAT_CLAUDE_ENABLED off, so a canary account keeps its OpenAI model.
    expect(resolveAnswerPrimary({ ...on, CHAT_CLAUDE_ENABLED: 'false' }, { overBudget: false, openaiModel: 'gpt-6-luna' })).toEqual({ provider: 'openai', model: 'gpt-6-luna' });
    expect(resolveAnswerPrimary({ ...on, ANTHROPIC_API_KEY: undefined }, { overBudget: false, openaiModel: 'gpt-4o' })).toEqual({ provider: 'openai', model: 'gpt-4o' });
    // An over-budget user under CHAT_BUDGET_DOWNGRADE stays on the cheap OpenAI model, as the planner does.
    expect(resolveAnswerPrimary({ ...on, CHAT_BUDGET_DOWNGRADE: 'true' }, { overBudget: true, openaiModel: 'gpt-4o-mini' })).toEqual({ provider: 'openai', model: 'gpt-4o-mini' });
  });

  it('the planner chain and the answer agree: Claude plans and answers, the OpenAI chat model is next for both', () => {
    expect(resolvePlannerChain(on, { overBudget: false }).map((t) => `${t.provider}:${t.model}`)).toEqual(['anthropic:claude-opus-5-5', 'openai:gpt-6-luna']);
    const primary = resolveAnswerPrimary(on, { overBudget: false, openaiModel: 'gpt-4o' });
    const chain = resolveAnswerChain(on, { primaryModel: primary.model, primaryProvider: primary.provider, secondary: { provider: 'openai', model: 'gpt-4o' } });
    expect(chain.map((t) => `${t.provider}:${t.model}`)).toEqual(['anthropic:claude-opus-5-5', 'openai:gpt-4o', 'openai:gpt-6-luna']);
    // Without the setting the chain is today's: OpenAI primary, then the default fallback.
    expect(resolveAnswerChain({ OPENAI_API_KEY: 'o' }, { primaryModel: 'gpt-4o' }).map((t) => `${t.provider}:${t.model}`)).toEqual(['openai:gpt-4o', 'openai:gpt-6-luna']);
  });

  it('Opus 5.6 and Sonnet 5.6 are treated like 5.5: no forced tool choice (a 400), thinking headroom', () => {
    for (const m of ['claude-opus-5-5', 'claude-opus-5-6', 'claude-sonnet-5-6']) {
      expect(anthropicSupportsForcedToolChoice(m)).toBe(false);
      expect(anthropicThinksByDefault(m)).toBe(true);
    }
    expect(anthropicSupportsForcedToolChoice('claude-sonnet-5')).toBe(true);
    expect(anthropicThinksByDefault('gpt-4o')).toBe(false);
  });

  it('planner system blocks: the base prompt carries the cache breakpoint, turn notes follow uncached and in order', () => {
    const msgs = [
      { role: 'system', content: 'BASE PROMPT' },
      { role: 'user', content: 'q' },
      { role: 'system', content: 'NOTE 1' },
      { role: 'system', content: 'NOTE 2' },
    ];
    const blocks = anthropicSystemBlocks(msgs);
    expect(blocks).toEqual([
      { type: 'text', text: 'BASE PROMPT', cache_control: { type: 'ephemeral' } },
      { type: 'text', text: 'NOTE 1\n\nNOTE 2' },
    ]);
    // Same text the planner saw before, so a Claude planner still sees every turn note.
    expect(blocks.map((b) => b.text).join('\n\n')).toBe(anthropicSystemText(msgs));
    expect(anthropicSystemBlocks([{ role: 'user', content: 'q' }])).toEqual([]);
  });

  it('route wiring: production answer through resolveAnswerPrimary, planner on cached blocks with thinking headroom', () => {
    const route = readFileSync(join(process.cwd(), 'src/app/api/app/chat/route.ts'), 'utf8');
    expect(route).toMatch(/resolveAnswerPrimary\(modelEnv, \{ overBudget: overBudgetEarly, openaiModel: chatModel \}\)/);
    expect(route).toMatch(/const sys = anthropicSystemBlocks\(plannerMessages\)/);
    expect(route).toMatch(/if \(claudeEffort \|\| anthropicThinksByDefault\(t\.model\)\) cbody\.max_tokens = plannerMaxTokens \+ CLAUDE_THINKING_HEADROOM/);
  });
});

describe('planner reasoning effort and production Claude effort (Eric 2026-12-22)', () => {
  it('CHAT_PLANNER_REASONING_EFFORT accepts none|low|medium, anything else is unset (= none)', () => {
    expect(resolvePlannerReasoningEffort({ CHAT_PLANNER_REASONING_EFFORT: 'Medium' })).toBe('medium');
    expect(resolvePlannerReasoningEffort({ CHAT_PLANNER_REASONING_EFFORT: 'xhigh' })).toBeUndefined();
    expect(resolvePlannerReasoningEffort({})).toBeUndefined();
  });
  it('CHAT_CLAUDE_EFFORT accepts low|medium|high, anything else is the model default', () => {
    expect(resolveClaudeEffort({ CHAT_CLAUDE_EFFORT: 'low' })).toBe('low');
    expect(resolveClaudeEffort({ CHAT_CLAUDE_EFFORT: 'max' })).toBeUndefined();
    expect(resolveClaudeEffort({})).toBeUndefined();
  });
});

describe('plannerEffortFor (Gemini review of #3613)', () => {
  it('sends the configured effort only to the configured planner model, and never to gpt-6-luna', async () => {
    const { plannerEffortFor } = await import('./planner-config');
    expect(plannerEffortFor('gpt-6.2-sol', 'gpt-6.2-sol', 'medium')).toBe('medium');
    expect(plannerEffortFor('gpt-6-luna', 'gpt-6.2-sol', 'medium')).toBeUndefined(); // a fallback
    expect(plannerEffortFor('gpt-6.2-sol', null, 'medium')).toBeUndefined(); // a budget downgrade replaced the primary
    expect(plannerEffortFor('gpt-6-luna', 'gpt-6-luna', 'medium')).toBeUndefined(); // luna takes only 'none' with tools
    expect(plannerEffortFor('gpt-6.2-sol', 'gpt-6.2-sol', undefined)).toBeUndefined();
  });
});
