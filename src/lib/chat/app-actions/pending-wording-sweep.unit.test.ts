/**
 * Pending-wording sweep (Agent 4 queue, 2026-11-28): no action answer says done, saved or added before the customer
 * clicks, on any surface. Production test 2026-11-28: before Save was clicked Mindy said "I've set up a saved search
 * called ...". Every write action, on every surface it is offered, is proposed with sample args and its reply is
 * checked; the Map's pre-click confirm text is swept too. A new write action fails here until it has a sample and a
 * confirm hint, so the rule can never silently skip one.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ACTIONS, type ActionSurface } from './registry';
import { createAppActionProposer, WRITE_CONFIRM_HINTS, APP_ACTIONS_NOTE, type ActionEvent } from './propose';
import { HELP_ENTRIES } from '@/lib/ask-mindy/help-answers';

/** Wording that claims the change already happened. */
const CLAIMS_DONE = /\b(?:i'?ve|i have|we'?ve|we have|mindy has|mindy'?s)\s+(?:now\s+)?(?:added|saved|sent|set up|created|changed|updated|removed|moved|stopped|paused|turned|switched|scheduled)\b|\b(?:is|are|was|were|has been|have been)\s+(?:now\s+)?(?:saved|added|set up|set|changed|updated|removed|moved|stopped|paused|switched|scheduled|on|off)\b|\bdone\b|\b(?:saved|added|removed|updated|changed)\s*[.!]/i;

const PID = '1b2c3d4e-0000-4000-8000-00000000abcd';
const SID = '2b2c3d4e-0000-4000-8000-00000000abcd';
const NID = 'abc123def456';
const CID = 'W912DY-20-C-0001';

/** Sample args per write action: every branch of its pending sentence. */
const SAMPLES: Record<string, Array<Record<string, unknown>>> = {
  'map.save_search': [{ name: 'Roofing in Texas', alert_frequency: 'daily' }, { name: 'Roofing in Texas', alert_frequency: 'off' }],
  'map.update_alert': [{ search_id: SID, alert_frequency: 'weekly' }, { search_id: SID, alert_frequency: 'off' }],
  'map.add_to_pursuits': [{ kind: 'opportunity', notice_id: NID }, { kind: 'recompete', contract_id: CID }],
  'map.remove_from_pursuits': [{ pursuit_id: PID }, { notice_id: NID }],
  'settings.set_alerts': [{ frequency: 'weekly' }, { frequency: 'mwf' }, { frequency: 'weekdays' }, { enabled: false }, { enabled: true }, { frequency: 'paused' }],
  'settings.set_briefings': [{ frequency: 'daily' }, { enabled: false }, { enabled: true }],
  'settings.stop_emails': [{ scope: 'alerts' }, { scope: 'briefings' }, { scope: 'all' }],
  'pursuits.add': [{ kind: 'opportunity', notice_id: NID }, { kind: 'recompete', contract_id: CID }],
  'pursuits.set_stage': ['tracking', 'pursuing', 'bidding', 'submitted', 'won', 'lost'].map((stage) => ({ pursuit_id: PID, stage })),
  'pursuits.remove': [{ pursuit_id: PID }, { notice_id: NID }],
  'opportunities.save': [{ notice_id: NID }],
};

const writes = Object.entries(ACTIONS).filter(([, d]) => d.kind === 'write');
/** The sentence the model is told to use (it can itself hold a quoted search name, so read up to the closing '" '). */
const sayOf = (note: string) => (note.match(/Say exactly: "(.+?)"(?: Never|$)/) ?? [])[1] ?? '';

describe('the done-claim detector', () => {
  it('catches the production wording and its cousins; passes click instructions', () => {
    for (const bad of ['I\'ve set up a saved search called Roofing in Texas.', 'Saved.', 'Your alerts are now set to weekly.', 'Done!', 'Mindy has added it to My Pursuits.', 'That pursuit has been moved to bidding.'])
      expect(bad, bad).toMatch(CLAIMS_DONE);
    for (const ok of ['Click Save to save this view as "Roofing" with daily alerts.', 'Click Change to turn your opportunity alert emails back on.', 'Click Move to move that pursuit to won.'])
      expect(ok, ok).not.toMatch(CLAIMS_DONE);
  });
});

describe('every write action is told it is NOT DONE, with a click sentence that claims nothing', () => {
  it('every write action has a confirm hint (button) and samples (a new write fails here until added)', () => {
    for (const [name, d] of writes) {
      expect(d.needsConfirm, name).toBe(true);
      expect(WRITE_CONFIRM_HINTS[name], `${name}: WRITE_CONFIRM_HINTS`).toBeDefined();
      expect(SAMPLES[name]?.length, `${name}: SAMPLES`).toBeGreaterThan(0);
    }
  });

  const cases = writes.flatMap(([name, d]) => d.surfaces.flatMap((surface) => (SAMPLES[name] ?? []).map((args) => [name, surface, args] as const)));
  it.each(cases)('%s on %s %j', (name, surface, args) => {
    const sent: ActionEvent[] = [];
    const p = createAppActionProposer({ surface: surface as ActionSurface, hasPro: true, emit: (e) => sent.push(e), newId: () => 'act-1' });
    p.observeToolResult('get_my_pipeline', JSON.stringify({ ids: [PID, SID, NID, CID] }));
    const r = p.propose({ name, args });
    expect(r.status, JSON.stringify(r)).toBe('proposed');
    expect(sent[0]?.needs_confirm).toBe(true);
    const note = String(r.note);
    expect(note).toMatch(/^NOT DONE YET: /);
    const say = sayOf(note);
    expect(say.startsWith(`Click ${WRITE_CONFIRM_HINTS[name].button} to `), say).toBe(true);
    expect(say, say).not.toMatch(CLAIMS_DONE);
    expect(say).toMatch(/\.$/);
  });
});

describe('view actions and the system note never claim a change', () => {
  it('navigate says where it is and to click Open; a view change says what it set the page to show', () => {
    const mk = (surface: ActionSurface) => createAppActionProposer({ surface, hasPro: true, emit: () => {}, newId: () => 'v1' });
    const nav = String(mk('app').propose({ name: 'app.navigate', args: { destination: 'billing' } }).note);
    expect(sayOf(nav)).toBe("It's in Settings → Billing & credits. Click Open below.");
    expect(nav).toMatch(/nothing has opened yet/);
    const view = String(mk('map').propose({ name: 'map.search', args: { q: 'roofing' } }).note);
    expect(view).toMatch(/Do not say it was done/);
  });
  it('every quoted example in APP_ACTIONS_NOTE is a click instruction, never a done claim', () => {
    const quoted = [...APP_ACTIONS_NOTE.matchAll(/"([^"]+)"/g)].map((m) => m[1]).filter((q) => /^Click /.test(q));
    expect(quoted.length).toBeGreaterThan(0);
    for (const q of quoted) expect(q).not.toMatch(CLAIMS_DONE);
    expect(APP_ACTIONS_NOTE).toMatch(/never write "I've added", "I've sent", "saved" or "done"/);
  });
});

describe('the Map confirm card (client) asks; it never says done before the click', () => {
  const MAP = readFileSync(join(process.cwd(), 'src/app/opportunity-map/route.ts'), 'utf8');
  it('ACT_WRITES button labels equal the server hints for every Map write', () => {
    const line = MAP.slice(MAP.indexOf('var ACT_WRITES={'), MAP.indexOf('};', MAP.indexOf('var ACT_WRITES={')));
    const table = Object.fromEntries([...line.matchAll(/'([a-z_.]+)':'([^']+)'/g)].map((m) => [m[1], m[2]]));
    const mapWrites = writes.filter(([, d]) => d.surfaces.includes('map')).map(([n]) => n);
    expect(Object.keys(table).sort()).toEqual([...mapWrites].sort());
    for (const n of mapWrites) expect(table[n], n).toBe(WRITE_CONFIRM_HINTS[n].button);
  });
  it('every pre-click confirm line is a question with no done claim', () => {
    const fn = MAP.slice(MAP.indexOf('function actConfirmText('), MAP.indexOf('function actPost('));
    const lines = [...fn.matchAll(/return '([^']*)'/g)].map((m) => m[1]);
    expect(lines.length).toBeGreaterThanOrEqual(3);
    for (const l of lines) expect(l, l).not.toMatch(CLAIMS_DONE);
    expect(fn.match(/\?'/g)?.length).toBeGreaterThanOrEqual(lines.length);
  });
});

describe('help answers never claim Mindy changed something', () => {
  it.each(Object.values(HELP_ENTRIES).map((e) => [e.id, e.answer] as const))('%s', (_id, answer) => {
    expect(answer).not.toMatch(/\b(?:i'?ve|i have|we'?ve|mindy has)\s+(?:now\s+)?(?:added|saved|sent|set up|created|changed|updated|removed|moved|stopped|paused|cancel+ed|unsubscribed)\b/i);
  });
});
