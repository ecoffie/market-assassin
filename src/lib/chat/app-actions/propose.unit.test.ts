import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  appActionsEnabledFor, parseActionSurface, actionNamesFor, proposeAppActionToolDef, createAppActionProposer,
  PROPOSE_APP_ACTION, APP_ACTIONS_NOTE, ACTION_OWNED_WRITE_TOOLS, actionOwnedWriteToolsFor, WRITE_CONFIRM_HINTS, pendingWriteNote, SOURCED_ID_ACTIONS, type ActionEvent,
} from './propose';
import { ACTIONS, MAX_ACTIONS_PER_TURN, RECORD_ACTION_ROUTES, PURSUIT_STAGES } from './registry';
import { parseSettingsAction, ALERT_FREQ, BRIEFING_FREQ } from '@/lib/app/settings-writes';

const mk = (o: { surface?: 'map' | 'app'; hasPro?: boolean; actingScope?: 'own' | 'client' | 'unavailable' } = {}) => {
  const sent: ActionEvent[] = [];
  let n = 0;
  const p = createAppActionProposer({ surface: o.surface ?? 'map', hasPro: o.hasPro ?? false, actingScope: o.actingScope, emit: (e) => sent.push(e), newId: () => `act-${++n}` });
  return { p, sent };
};

describe('appActionsEnabledFor (flag + allowlist, default off)', () => {
  it('off without the flag, on only for listed emails or *', () => {
    expect(appActionsEnabledFor('eric@x.com', {})).toBe(false);
    expect(appActionsEnabledFor('eric@x.com', { ASK_MINDY_APP_ACTIONS_ALLOWLIST: 'eric@x.com' })).toBe(false);
    expect(appActionsEnabledFor('Eric@X.com', { ASK_MINDY_APP_ACTIONS: 'true', ASK_MINDY_APP_ACTIONS_ALLOWLIST: ' eric@x.com ,erika@x.com' })).toBe(true);
    expect(appActionsEnabledFor('other@x.com', { ASK_MINDY_APP_ACTIONS: 'true', ASK_MINDY_APP_ACTIONS_ALLOWLIST: 'eric@x.com' })).toBe(false);
    expect(appActionsEnabledFor('any@x.com', { ASK_MINDY_APP_ACTIONS: 'true', ASK_MINDY_APP_ACTIONS_ALLOWLIST: '*' })).toBe(true);
    expect(appActionsEnabledFor(null, { ASK_MINDY_APP_ACTIONS: 'true', ASK_MINDY_APP_ACTIONS_ALLOWLIST: '*' })).toBe(false);
    expect(appActionsEnabledFor('eric@x.com', { ASK_MINDY_APP_ACTIONS: '1', ASK_MINDY_APP_ACTIONS_ALLOWLIST: '*' })).toBe(false);
  });
});

describe('parseActionSurface', () => {
  it('explicit surface wins; the Map drawer is recognised by its display hint; default is the app', () => {
    expect(parseActionSurface({ surface: 'map' })).toBe('map');
    expect(parseActionSurface({ surface: 'app', display: 'narrow_panel' })).toBe('app');
    expect(parseActionSurface({ display: 'narrow_panel' })).toBe('map');
    expect(parseActionSurface({})).toBe('app');
    expect(parseActionSurface({ surface: 'evil' })).toBe('app');
  });
});

describe('proposeAppActionToolDef', () => {
  it('names only this surface\'s registered actions; no top-level oneOf/anyOf (providers refuse it)', () => {
    const def = proposeAppActionToolDef('map');
    expect(def.function.name).toBe(PROPOSE_APP_ACTION);
    const params = def.function.parameters as Record<string, unknown>;
    expect(params.type).toBe('object');
    expect(params).not.toHaveProperty('oneOf');
    expect(params).not.toHaveProperty('anyOf');
    expect((params.properties as { name: { enum: string[] } }).name.enum).toEqual(actionNamesFor('map'));
    for (const n of actionNamesFor('map')) expect(def.function.description).toContain(n);
  });
  it('the app surface has app.navigate (Phase A) and the settings writes (Phase B); the Map keeps its own actions', () => {
    expect(actionNamesFor('app')).toEqual(['app.navigate', 'settings.set_alerts', 'settings.set_briefings', 'settings.stop_emails', 'pursuits.add', 'pursuits.set_stage', 'pursuits.remove', 'opportunities.save']);
    expect(actionNamesFor('map')).not.toContain('app.navigate');
    const def = proposeAppActionToolDef('app');
    expect((def.function.parameters as { properties: { name: { enum: string[] } } }).properties.name.enum).toEqual(['app.navigate', 'settings.set_alerts', 'settings.set_briefings', 'settings.stop_emails', 'pursuits.add', 'pursuits.set_stage', 'pursuits.remove', 'opportunities.save']);
    expect(def.function.description).toContain('app.navigate');
  });
});

describe('createAppActionProposer', () => {
  it('a valid view action is emitted once, normalised by the registry, and the model is told "proposed", never done', () => {
    const { p, sent } = mk();
    const r = p.propose({ name: 'map.apply_view', args: { q: '  janitorial  ', filters: { state: 'fl, ga' } } });
    expect(r).toMatchObject({ status: 'proposed', id: 'act-1' });
    expect(String(r.note)).toMatch(/Do not say it was done/);
    expect(sent).toEqual([{ type: 'action', id: 'act-1', name: 'map.apply_view', args: { q: 'janitorial', filters: { state: 'FL,GA' } } }]);
    expect(sent[0]).not.toHaveProperty('needs_confirm');
  });

  it('invalid input is refused whole and nothing is emitted (unknown name, unknown arg, bad value, wrong surface)', () => {
    const { p, sent } = mk();
    expect(p.propose({ name: 'map.delete_everything', args: {} })).toMatchObject({ status: 'rejected', reason: 'unknown' });
    expect(p.propose({ name: 'map.search', args: { q: 'x y', url: 'https://evil' } })).toMatchObject({ status: 'rejected', reason: 'arg:url' });
    expect(p.propose({ name: 'map.go_to', args: { state: 'Florida' } })).toMatchObject({ status: 'rejected', reason: 'place' });
    expect(p.propose({ name: 'map.search', args: { q: '<script>' } })).toMatchObject({ status: 'rejected', reason: 'q' });
    expect(p.propose({} as Record<string, unknown>)).toMatchObject({ status: 'rejected' });
    expect(sent).toEqual([]);
    const app = mk({ surface: 'app' });
    expect(app.p.propose({ name: 'map.search', args: { q: 'janitorial' } })).toMatchObject({ status: 'rejected', reason: 'surface' });
    expect(app.sent).toEqual([]);
  });

  it(`at most ${MAX_ACTIONS_PER_TURN} accepted per turn; refusals do not use up the budget`, () => {
    const { p, sent } = mk();
    p.propose({ name: 'map.go_to', args: { state: 'zz9' } }); // refused
    for (let i = 0; i < MAX_ACTIONS_PER_TURN; i++) expect(p.propose({ name: 'map.go_to', args: { state: 'FL' } }).status).toBe('proposed');
    expect(p.propose({ name: 'map.go_to', args: { national: true } })).toMatchObject({ status: 'rejected', reason: 'max' });
    expect(sent).toHaveLength(MAX_ACTIONS_PER_TURN);
    expect(p.log.map((l) => l.outcome)).toEqual(['rejected:place', 'proposed', 'proposed', 'proposed', 'rejected:max']);
  });

  it('map.open_record only for a notice id a tool returned THIS turn (never one only the model typed)', () => {
    const { p, sent } = mk();
    expect(p.propose({ name: 'map.open_record', args: { notice_id: 'abc123def' } })).toMatchObject({ status: 'rejected', reason: 'unsourced' });
    // A previous action's own reply is not evidence.
    p.observeToolResult(PROPOSE_APP_ACTION, '{"notice_id":"abc123def"}');
    expect(p.propose({ name: 'map.open_record', args: { notice_id: 'abc123def' } })).toMatchObject({ status: 'rejected', reason: 'unsourced' });
    p.observeToolResult('find_opportunities', JSON.stringify({ open: [{ notice_id: 'abc123def', title: 'Janitorial' }] }));
    expect(p.propose({ name: 'map.open_record', args: { notice_id: 'abc123def' } })).toMatchObject({ status: 'proposed' });
    expect(sent.map((e) => e.name)).toEqual(['map.open_record']);
  });

  it('a pro-gated or write action follows the gate and carries needs_confirm (registry entries injected for the test)', () => {
    const saved = { ...ACTIONS };
    try {
      ACTIONS['map.save_test'] = { ...ACTIONS['map.search'], kind: 'write', needsConfirm: true, gate: 'pro' };
      const free = mk({ hasPro: false });
      expect(free.p.propose({ name: 'map.save_test', args: { q: 'janitorial' } })).toMatchObject({ status: 'rejected', reason: 'gate' });
      expect(free.sent).toEqual([]);
      const pro = mk({ hasPro: true });
      const r = pro.p.propose({ name: 'map.save_test', args: { q: 'janitorial' } });
      expect(r).toMatchObject({ status: 'proposed' });
      expect(String(r.note)).toMatch(/NOT DONE YET/);
      expect(String(r.note)).toContain('Click the button under this answer to confirm it.');
      expect(pro.sent[0]).toMatchObject({ name: 'map.save_test', needs_confirm: true });
    } finally {
      for (const k of Object.keys(ACTIONS)) if (!(k in saved)) delete ACTIONS[k];
    }
  });
});

describe('pending writes are worded as waiting, never as done (prod: "I\'ve sent … to your pursuits" before Add)', () => {
  it('every registered write has a hint, and each MAP write\'s button matches the Map client\'s ACT_WRITES label', () => {
    expect(Object.keys(WRITE_CONFIRM_HINTS).sort()).toEqual(Object.entries(ACTIONS).filter(([, d]) => d.needsConfirm).map(([n]) => n).sort());
    const writes = Object.entries(ACTIONS).filter(([, d]) => d.needsConfirm && d.surfaces.includes('map')).map(([n]) => n).sort();
    const mapSrc = readFileSync(join(process.cwd(), 'src/app/opportunity-map/route.ts'), 'utf8');
    const m = mapSrc.match(/var ACT_WRITES=(\{[^}]*\});/);
    expect(m).not.toBeNull();
    const client = JSON.parse(m![1].replace(/'/g, '"')) as Record<string, string>;
    for (const n of writes) expect(client[n]).toBe(WRITE_CONFIRM_HINTS[n].button);
  });

  it('add_to_pursuits returns the click instruction and forbids done-wording', () => {
    const note = pendingWriteNote('map.add_to_pursuits');
    expect(note).toContain('Say exactly: "Click Add to save it to My Pursuits."');
    expect(note).toMatch(/NOT DONE YET/);
    expect(note).toMatch(/Never write "I've added", "I've sent"/);
  });

  it('the proposer hands the model that note for a real pursuits write', () => {
    const { p, sent } = mk();
    p.observeToolResult('find_opportunities', JSON.stringify({ open: [{ notice_id: 'abc123def' }] }));
    const r = p.propose({ name: 'map.add_to_pursuits', args: { kind: 'opportunity', notice_id: 'abc123def' } });
    expect(r).toMatchObject({ status: 'proposed', note: pendingWriteNote('map.add_to_pursuits') });
    expect(sent[0]).toMatchObject({ name: 'map.add_to_pursuits', needs_confirm: true });
  });

  it('the system note tells the model a write is waiting until the click', () => {
    expect(APP_ACTIONS_NOTE).toMatch(/only WAITING until the customer clicks/);
    expect(APP_ACTIONS_NOTE).toContain('Click Add to save it to My Pursuits');
  });
});

describe('chat route wiring (static guard)', () => {
  const src = readFileSync(join(process.cwd(), 'src/app/api/app/chat/route.ts'), 'utf8');
  it('never offered on card turns, only behind the flag, only where the surface has actions', () => {
    expect(src).toMatch(/const actions: AppActionProposer \| null = !cardCtx && appActionsEnabledFor\(auth\.email\) && actionNamesFor\(actionSurface\)\.length/);
  });
  it('the tool runs only through the proposer, and every successful result feeds the open_record evidence', () => {
    expect(src).toMatch(/if \(actions && n === PROPOSE_APP_ACTION\) \{\s*const r = actions\.propose\(a\);/);
    expect(src).toMatch(/onResult: \(n: string, c: string\) => actions\.observeToolResult\(n, c\)/);
  });
  it('research mode: the actions note rides in the per-turn system part, never the cached static prefix', () => {
    expect(src).toMatch(/system: RESEARCH_SYSTEM_STATIC,\n\s*systemDynamic: researchSystemDynamic\(\{ today, profileBlock: userProfileBlock(, attachments: \[[^\]]*\])? \}\) \+ \(actions \? `\\n\\n\$\{APP_ACTIONS_NOTE\}` : ''\)( \+ \(fileHint \? `\\n\\n\$\{fileHint\}` : ''\))?( \+ \(deliverable \? `\\n\\n\$\{deliverable\}` : ''\))?( \+ \(harness \? `\\n\\n\$\{harness\.systemAddition\}` : ''\))?,/);
  });
});

describe('every write action is pending until the click (production test 2026-11-28: "I\'ve set up a saved search ...")', () => {
  const pending = (name: string, args: Record<string, unknown>, evidence?: string) => {
    const { p } = mk();
    if (evidence) p.observeToolResult('find_opportunities', evidence);
    return p.propose({ name, args });
  };
  it('save_search names the search and its frequency, and forbids done-wording', () => {
    const r = pending('map.save_search', { name: 'TEST actions smoke', alert_frequency: 'daily' });
    expect(r.status).toBe('proposed');
    expect(String(r.note)).toContain('Say exactly: "Click Save to save this view as "TEST actions smoke" with daily alerts."');
    expect(String(r.note)).toMatch(/NOT DONE YET/);
    expect(String(r.note)).toMatch(/"I've set up", "I've created"/);
  });
  it('update_alert names the new frequency (and "off" reads as paused)', () => {
    const id = '0b0b0b0b-1111-4222-8333-444444444444';
    expect(String(pending('map.update_alert', { search_id: id, alert_frequency: 'weekly' }).note)).toContain('"Click Change to switch that search to weekly alerts."');
    expect(String(pending('map.update_alert', { search_id: id, alert_frequency: 'off' }).note)).toContain('"Click Change to pause that search\'s alerts."');
  });
  it('add_to_pursuits and remove_from_pursuits are pending too', () => {
    const ev = JSON.stringify({ open: [{ notice_id: 'abc123def' }] });
    expect(String(pending('map.add_to_pursuits', { kind: 'opportunity', notice_id: 'abc123def' }, ev).note)).toContain('"Click Add to save it to My Pursuits."');
    expect(String(pending('map.remove_from_pursuits', { notice_id: 'abc123def' }, ev).note)).toContain('"Click Remove to remove it from My Pursuits."');
  });
  it('every registered write gets the NOT DONE YET note', () => {
    for (const [n, d] of Object.entries(ACTIONS)) if (d.needsConfirm) expect(pendingWriteNote(n)).toMatch(/^NOT DONE YET/);
  });
});

describe('app actions own saved-search writes (production test 2026-11-28: update_market_schedule ran with no confirm)', () => {
  it('the direct schedule writes are the deny-listed set; the note says saves and alert changes go only through the actions', () => {
    expect([...ACTION_OWNED_WRITE_TOOLS].sort()).toEqual(['schedule_market_search', 'update_market_schedule']);
    expect(APP_ACTIONS_NOTE).toMatch(/Saving a search or changing its alerts goes ONLY through map\.save_search \/ map\.update_alert/);
    expect(APP_ACTIONS_NOTE).toMatch(/daily, weekly or off; say plainly that other schedules, such as certain weekdays, are not available/);
  });
  it('the route deny-lists them on a turn that offers map actions and on card turns (never on /app)', () => {
    const src = readFileSync(join(process.cwd(), 'src/app/api/app/chat/route.ts'), 'utf8');
    expect(src).toMatch(/const blockedToolNames = cardCtx\s*\?\s*actionOwnedWriteToolsFor\('map'\)\s*:\s*actions\s*\?\s*actionOwnedWriteToolsFor\(actions\.surface\)\s*:\s*null;/);
    expect(src).toMatch(/\.\.\.\(blockedToolNames \? \{ blockedToolNames \} : \{\}\),/);
  });
});

describe('app.navigate: "take me to ..." (Phase A, approved for Mindy Day 2026-11-28)', () => {
  it('a valid destination is emitted as a view (no confirm), and the model is told the page has NOT opened', () => {
    const { p, sent } = mk({ surface: 'app' });
    const r = p.propose({ name: 'app.navigate', args: { destination: 'alert_settings' } });
    expect(r).toMatchObject({ status: 'proposed' });
    expect(String(r.note)).toContain('Say exactly: "It\'s in Settings → Alerts & matching. Click Open below." Never say the page opened.');
    expect(sent).toEqual([{ type: 'action', id: 'act-1', name: 'app.navigate', args: { destination: 'alert_settings' } }]);
    expect(sent[0]).not.toHaveProperty('needs_confirm');
  });
  it('each destination has its own "where it is" label', () => {
    const want: Record<string, string> = { my_documents: 'My Documents', my_pursuits: 'Pipeline', alert_settings: 'Settings → Alerts & matching', billing: 'Settings → Billing & credits' };
    for (const [d, label] of Object.entries(want)) {
      const { p } = mk({ surface: 'app' });
      expect(String(p.propose({ name: 'app.navigate', args: { destination: d } }).note)).toContain(`It's in ${label}.`);
    }
  });
  it('no free-form routes: an unknown destination, a URL, a panel id or an extra arg is refused whole', () => {
    const { p, sent } = mk({ surface: 'app' });
    expect(p.propose({ name: 'app.navigate', args: { destination: 'admin' } })).toMatchObject({ status: 'rejected', reason: 'destination' });
    expect(p.propose({ name: 'app.navigate', args: { destination: '/app?panel=settings' } })).toMatchObject({ status: 'rejected', reason: 'destination' });
    expect(p.propose({ name: 'app.navigate', args: { destination: 'billing', url: 'https://evil' } })).toMatchObject({ status: 'rejected', reason: 'arg:url' });
    expect(p.propose({ name: 'app.navigate', args: {} })).toMatchObject({ status: 'rejected', reason: 'destination' });
    expect(sent).toEqual([]);
  });
  it('the Map surface cannot propose app.navigate', () => {
    const { p } = mk({ surface: 'map' });
    expect(p.propose({ name: 'app.navigate', args: { destination: 'billing' } })).toMatchObject({ status: 'rejected', reason: 'surface' });
  });
  it('the system note teaches the "where it is" line and forbids claiming the page opened', () => {
    expect(APP_ACTIONS_NOTE).toMatch(/propose app\.navigate and say in one line where it is \(My Documents; Pipeline; Settings → Alerts & matching; Settings → Billing & credits\), then "Click Open below"; never say the page opened/);
  });
});

describe('the saved-search deny-list follows the surface (only where the confirmed actions exist)', () => {
  it('Map: deny-listed; /app (app.navigate only): not deny-listed, so chat there can still create alerts', () => {
    expect(actionOwnedWriteToolsFor('map')).toBe(ACTION_OWNED_WRITE_TOOLS);
    expect(actionOwnedWriteToolsFor('app')).toBeNull();
  });
});

describe('Phase B: settings writes in /app (tasks/ask-mindy-operates-mindy-plan.md)', () => {
  const app = () => mk({ surface: 'app' });
  it('alerts: a valid change is a confirmed write with a specific "click to" sentence', () => {
    const { p, sent } = app();
    const r = p.propose({ name: 'settings.set_alerts', args: { frequency: 'weekly' } });
    expect(r).toMatchObject({ status: 'proposed' });
    expect(String(r.note)).toContain('Say exactly: "Click Change to send your opportunity alert emails weekly."');
    expect(String(r.note)).toMatch(/^NOT DONE YET/);
    expect(sent[0]).toMatchObject({ name: 'settings.set_alerts', args: { frequency: 'weekly' }, needs_confirm: true });
  });
  it('alerts: Mon/Wed/Fri, pause and turn back on read plainly', () => {
    const say = (args: Record<string, unknown>) => String(app().p.propose({ name: 'settings.set_alerts', args }).note);
    expect(say({ frequency: 'mwf' })).toContain('"Click Change to send your opportunity alert emails on Monday, Wednesday and Friday."');
    expect(say({ enabled: false })).toContain('"Click Change to pause your opportunity alert emails."');
    expect(say({ enabled: true })).toContain('"Click Change to turn your opportunity alert emails back on."');
  });
  it('briefings and stop-emails: the paid plan is never changed, and the sentence says so', () => {
    expect(String(app().p.propose({ name: 'settings.set_briefings', args: { frequency: 'daily' } }).note)).toContain('"Click Change to send your briefing emails daily."');
    const r = app().p.propose({ name: 'settings.stop_emails', args: { scope: 'all' } });
    expect(String(r.note)).toContain('"Click Stop emails to stop all Mindy emails (your paid plan is not changed)."');
  });
  it('refuses bad values, empty args, a contradiction (off + daily), unknown args and the Map surface', () => {
    const { p, sent } = app();
    expect(p.propose({ name: 'settings.set_alerts', args: { frequency: 'hourly' } })).toMatchObject({ status: 'rejected', reason: 'frequency' });
    expect(p.propose({ name: 'settings.set_alerts', args: {} })).toMatchObject({ status: 'rejected', reason: 'empty' });
    expect(p.propose({ name: 'settings.set_alerts', args: { enabled: false, frequency: 'daily' } })).toMatchObject({ status: 'rejected', reason: 'conflict' });
    expect(p.propose({ name: 'settings.set_briefings', args: { frequency: 'weekdays' } })).toMatchObject({ status: 'rejected', reason: 'frequency' });
    expect(p.propose({ name: 'settings.stop_emails', args: { scope: 'plan' } })).toMatchObject({ status: 'rejected', reason: 'scope' });
    expect(p.propose({ name: 'settings.set_alerts', args: { frequency: 'weekly', email: 'x@y.com' } })).toMatchObject({ status: 'rejected', reason: 'arg:email' });
    expect(sent).toEqual([]);
    expect(mk({ surface: 'map' }).p.propose({ name: 'settings.set_alerts', args: { frequency: 'weekly' } })).toMatchObject({ status: 'rejected', reason: 'surface' });
  });
  it('frequency values are exactly what POST /api/alerts/preferences accepts', () => {
    const src = readFileSync(join(process.cwd(), 'src/app/api/alerts/preferences/route.ts'), 'utf8');
    expect(src).toContain("const valid = ['daily', 'weekdays', 'weekends', 'mwf', 'tth', 'weekly', 'paused'];");
    expect(src).toContain("['daily', 'weekly', 'paused'].includes(briefingFrequency)");
  });
  it('the system note teaches the settings writes, the click rule and that the plan is never changed', () => {
    expect(APP_ACTIONS_NOTE).toMatch(/propose settings\.set_alerts, settings\.set_briefings or settings\.stop_emails: each shows a confirm button and nothing changes until they click it\. Stopping emails never changes the paid plan/);
  });
  it('/app still keeps the direct saved-search tools (no confirmed save action there)', () => {
    expect(actionOwnedWriteToolsFor('app')).toBeNull();
  });
  // Own account only (#2679 review, server half): the routes write to the ACTIVE workspace, so in a client workspace a
  // settings change would land on the client's account. The card refuses too; the server never offers it.
  it.each(['client', 'unavailable'] as const)('acting scope %s: every settings write is refused and nothing is sent', (actingScope) => {
    const { p, sent } = mk({ surface: 'app', actingScope });
    for (const [name, args] of [['settings.set_alerts', { frequency: 'weekly' }], ['settings.set_briefings', { frequency: 'daily' }], ['settings.stop_emails', { scope: 'all' }]] as const) {
      const r = p.propose({ name, args });
      expect(r).toMatchObject({ status: 'rejected', reason: 'scope' });
      expect(String(r.message)).toMatch(/switch back to their own account/);
    }
    expect(sent).toEqual([]);
    // A view action is not a write on anyone's record: still offered in a client workspace.
    expect(p.propose({ name: 'app.navigate', args: { destination: 'my_pursuits' } })).toMatchObject({ status: 'proposed' });
  });
  it('acting scope own (and the default): settings writes are proposed', () => {
    expect(mk({ surface: 'app', actingScope: 'own' }).p.propose({ name: 'settings.stop_emails', args: { scope: 'alerts' } })).toMatchObject({ status: 'proposed' });
    expect(mk({ surface: 'app' }).p.propose({ name: 'settings.stop_emails', args: { scope: 'alerts' } })).toMatchObject({ status: 'proposed' });
  });
  it('the chat route passes its acting scope to the proposer', () => {
    const src = readFileSync(join(process.cwd(), 'src/app/api/app/chat/route.ts'), 'utf8');
    expect(src).toMatch(/createAppActionProposer\(\{[^}]*actingScope: actingScope\.kind/);
  });
  // Contract with the merged client (#2644): every event this server can send renders a card; the client parser
  // accepts exactly what the server emits.
  it('every proposed settings event is accepted by the /app card parser, unchanged', () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ...ALERT_FREQ.map((frequency) => ['settings.set_alerts', { frequency }] as [string, Record<string, unknown>]),
      ['settings.set_alerts', { enabled: false }], ['settings.set_alerts', { enabled: true, frequency: 'daily' }],
      ...BRIEFING_FREQ.map((frequency) => ['settings.set_briefings', { frequency }] as [string, Record<string, unknown>]),
      ['settings.set_briefings', { enabled: true }],
      ...(['alerts', 'briefings', 'all'] as const).map((scope) => ['settings.stop_emails', { scope }] as [string, Record<string, unknown>]),
    ];
    for (const [name, args] of cases) {
      const { p, sent } = mk({ surface: 'app' });
      expect(p.propose({ name, args })).toMatchObject({ status: 'proposed' });
      const parsed = parseSettingsAction(sent[0]);
      expect(parsed, `${name} ${JSON.stringify(args)}`).not.toBeNull();
      expect(parsed).toMatchObject({ name, args });
    }
  });
});

describe('Phase C: records writes in /app (pursuits, stage, saved opportunity)', () => {
  const PID = '1b2c3d4e-0000-4000-8000-00000000abcd';
  const NID = 'abc123def456';
  const seen = (content: string) => { const m = mk({ surface: 'app' }); m.p.observeToolResult('get_my_pipeline', content); return m; };
  it('each is an /app confirmed write, signed-in gate', () => {
    for (const n of SOURCED_ID_ACTIONS) expect(ACTIONS[n]).toMatchObject({ surfaces: ['app'], kind: 'write', needsConfirm: true, gate: 'signed_in' });
  });
  it('add / stage / remove / save: proposed with NOT DONE YET and a specific "click to" sentence', () => {
    const { p, sent } = seen(JSON.stringify({ items: [{ id: PID, notice_id: NID }] }));
    expect(String(p.propose({ name: 'pursuits.add', args: { kind: 'opportunity', notice_id: NID } }).note)).toContain('Say exactly: "Click Add to add it to My Pursuits."');
    expect(String(p.propose({ name: 'pursuits.set_stage', args: { pursuit_id: PID, stage: 'bidding' } }).note)).toContain('Say exactly: "Click Move to move that pursuit to bidding."');
    expect(String(p.propose({ name: 'opportunities.save', args: { notice_id: NID } }).note)).toMatch(/^NOT DONE YET[\s\S]*"Click Save to save it to your saved opportunities\."/);
    expect(sent.map((e) => [e.name, e.needs_confirm])).toEqual([['pursuits.add', true], ['pursuits.set_stage', true], ['opportunities.save', true]]);
    const r = seen(PID).p.propose({ name: 'pursuits.remove', args: { pursuit_id: PID } });
    expect(String(r.note)).toContain('"Click Remove to remove it from My Pursuits."');
  });
  it('refuses an id no tool returned in this answer (typed from memory or injected)', () => {
    const { p, sent } = seen(JSON.stringify({ items: [{ id: PID }] }));
    expect(p.propose({ name: 'pursuits.add', args: { kind: 'opportunity', notice_id: NID } })).toMatchObject({ status: 'rejected', reason: 'unsourced' });
    expect(p.propose({ name: 'pursuits.set_stage', args: { pursuit_id: '1b2c3d4e-0000-4000-8000-00000000ffff', stage: 'won' } })).toMatchObject({ status: 'rejected', reason: 'unsourced' });
    expect(p.propose({ name: 'opportunities.save', args: { notice_id: NID } })).toMatchObject({ status: 'rejected', reason: 'unsourced' });
    expect(p.propose({ name: 'pursuits.add', args: { kind: 'recompete', contract_id: 'W912DY-20-C-0001' } })).toMatchObject({ status: 'rejected', reason: 'unsourced' });
    expect(sent).toEqual([]);
  });
  it('refuses bad stage (archived stays a page action), mixed targets, unknown args and the Map surface', () => {
    const { p } = seen(`${PID} ${NID}`);
    expect(p.propose({ name: 'pursuits.set_stage', args: { pursuit_id: PID, stage: 'archived' } })).toMatchObject({ status: 'rejected', reason: 'stage' });
    expect(p.propose({ name: 'pursuits.set_stage', args: { pursuit_id: 'not-a-uuid', stage: 'won' } })).toMatchObject({ status: 'rejected', reason: 'pursuit_id' });
    expect(p.propose({ name: 'pursuits.remove', args: { pursuit_id: PID, notice_id: NID } })).toMatchObject({ status: 'rejected', reason: 'target' });
    expect(p.propose({ name: 'pursuits.add', args: { kind: 'opportunity', notice_id: NID, contract_id: 'X1' } })).toMatchObject({ status: 'rejected', reason: 'target' });
    expect(p.propose({ name: 'opportunities.save', args: { notice_id: NID, email: 'x@y.com' } })).toMatchObject({ status: 'rejected', reason: 'arg:email' });
    expect(mk({ surface: 'map' }).p.propose({ name: 'pursuits.add', args: { kind: 'opportunity', notice_id: NID } })).toMatchObject({ status: 'rejected', reason: 'surface' });
  });
  it('stages are exactly the /api/pipeline PATCH stages minus archived, and the chat pipeline filter', () => {
    const src = readFileSync(join(process.cwd(), 'src/app/api/pipeline/route.ts'), 'utf8');
    expect(src).toContain("stage?: 'tracking' | 'pursuing' | 'bidding' | 'submitted' | 'won' | 'lost' | 'archived';");
    expect([...PURSUIT_STAGES]).toEqual(['tracking', 'pursuing', 'bidding', 'submitted', 'won', 'lost']);
  });
  it('route table: every records write has a route, and mindy-actions names are ones its parser accepts', () => {
    expect(Object.keys(RECORD_ACTION_ROUTES).sort()).toEqual([...SOURCED_ID_ACTIONS].sort());
    const parser = readFileSync(join(process.cwd(), 'src/lib/mindy-actions/write-actions.ts'), 'utf8');
    for (const r of Object.values(RECORD_ACTION_ROUTES)) if ('name' in r) expect(parser).toContain(`case '${r.name}':`);
    for (const r of Object.values(RECORD_ACTION_ROUTES)) expect(readFileSync(join(process.cwd(), `src/app${r.path}/route.ts`), 'utf8')).toContain(`export async function ${r.method}(`);
  });
  // Own account only (#2679 review item 2, server half): /api/app/mindy-actions and /api/pipeline write to the ACTIVE
  // workspace, so in a client workspace a records write would change the client's pursuits. The card refuses too.
  it.each(['client', 'unavailable'] as const)('acting scope %s: every records write is refused, even with a sourced id', (actingScope) => {
    const m = mk({ surface: 'app', actingScope });
    m.p.observeToolResult('get_my_pipeline', `${PID} ${NID}`);
    for (const [name, args] of [
      ['pursuits.add', { kind: 'opportunity', notice_id: NID }],
      ['pursuits.set_stage', { pursuit_id: PID, stage: 'bidding' }],
      ['pursuits.remove', { pursuit_id: PID }],
      ['opportunities.save', { notice_id: NID }],
    ] as const) {
      expect(m.p.propose({ name, args })).toMatchObject({ status: 'rejected', reason: 'scope' });
    }
    expect(m.sent).toEqual([]);
  });
  it('every records write is marked own-account only', () => {
    for (const n of SOURCED_ID_ACTIONS) expect(ACTIONS[n].ownAccountOnly).toBe(true);
  });
  it('the system note teaches the records writes and the look-it-up-first rule', () => {
    expect(APP_ACTIONS_NOTE).toMatch(/pursuits\.add, pursuits\.set_stage, pursuits\.remove or opportunities\.save, only with an id from a tool result in this answer \(call get_my_pipeline first/);
  });
});
