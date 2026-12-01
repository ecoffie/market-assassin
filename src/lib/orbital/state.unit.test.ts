/**
 * Mindy Orbital state: in_prod logic, unknown is never zero, email stripping, status-write validation, and no secret
 * reaches client code.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { allowedReleaseChatUrl, buildState, openPrPhase, inProdFromCompare, inProdFromProdCompare, nyDayStart, sanitizeAgentName, stripEmails, unavailable, validateStatusWrite, type Gathered } from './state';

const NOW = '2026-11-29T12:00:00.000Z';
const base = (over: Partial<Gathered> = {}): Gathered => ({
  now: NOW, prodSha: 'p'.repeat(40), open: [], merged: [], cron: { runs: 10, failures: 0, by_job: [] }, credentialHealth: null,
  openIncidents: 0, alertFires24h: 0, status: [], releaseChatUrl: null, githubMode: 'anonymous',
  shipped: { today: 12, d7: 361, d30: 668, reverts_30d: 0, today_starts_at: '2026-11-29T00:00:00-05:00' }, ...over,
});

describe('in_prod', () => {
  it('true only when production contains the merge; unknown when the comparison failed', () => {
    expect(inProdFromCompare('ahead')).toBe(true);
    expect(inProdFromCompare('identical')).toBe(true);
    expect(inProdFromCompare('behind')).toBe(false);
    expect(inProdFromCompare('diverged')).toBe(false);
    expect(inProdFromCompare(undefined)).toBeNull();
    expect(inProdFromCompare('error')).toBeNull();
  });
  it('only an in_prod merge produces a "live in production" event', () => {
    const s = buildState(base({ merged: [
      { number: 1, title: 'a', merged_at: '2026-11-29T10:00:00Z', merge_sha: 'm1', in_prod: true },
      { number: 2, title: 'b', merged_at: '2026-11-29T11:00:00Z', merge_sha: 'm2', in_prod: null },
    ] }));
    expect(s.events.filter((e) => e.type === 'deploy').map((e) => e.text)).toEqual(['#1 live in production']);
  });
});

describe('unknown is never zero', () => {
  it('missing tables and failed reads stay "unavailable" with a reason, not 0 or an empty "ok"', () => {
    const s = buildState(base({
      cron: unavailable('cron_job_runs table missing'),
      openIncidents: unavailable('ops_incidents table missing'),
      alertFires24h: unavailable('ops_alert_fires table missing'),
      status: unavailable('orbital_status table missing (migration not applied)'),
      credentialHealth: unavailable('cron_job_runs table missing'),
    }));
    expect(s.ops.alert_fires_24h).toEqual({ unavailable: true, reason: 'ops_alert_fires table missing' });
    expect(s.ops.open_incidents).not.toBe(0);
    expect(s.ops.cron).toMatchObject({ unavailable: true });
    expect(s.ops.status_board).toMatchObject({ unavailable: true, reason: expect.stringMatching(/migration not applied/) });
  });
  it('GitHub down: gh.ok false with the reason; production SHA missing is "unavailable", not a pass', () => {
    const s = buildState(base({ open: unavailable('GitHub open PRs: GitHub HTTP 503'), prodSha: null }));
    expect(s.gh).toMatchObject({ ok: false, error: 'GitHub open PRs: GitHub HTTP 503', prod_sha: null, prod_error: expect.any(String) });
  });
});

describe('emails never leave the server', () => {
  it('stripEmails and buildState remove anything email-shaped, everywhere in the payload', () => {
    expect(stripEmails('ping pro@example.com about it')).toBe('ping [email removed] about it');
    const s = buildState(base({
      status: [{ key: 'agent:design', kind: 'agent', state: 'working', job: 'Fixing alerts for jane.doe@corp.co.uk', data: {}, updated_at: NOW, updated_by: 'admin' }],
      merged: [{ number: 3, title: 'Fix for x@y.io', merged_at: NOW, merge_sha: 'm', in_prod: true }],
    }));
    expect(JSON.stringify(s)).not.toMatch(/@[a-z0-9-]+\.[a-z]/i);
    expect(s.agents.design!.job).toBe('Fixing alerts for [email removed]');
  });
});

describe('status writes', () => {
  it('validates agent / item / batch writes, strips emails, and never stores an email as the writer', () => {
    const a = validateStatusWrite({ kind: 'agent', agent: 'design', state: 'working', job: 'Orbital for a@b.com' }, NOW, 'eric@example.com');
    expect(a).toMatchObject({ ok: true, row: { key: 'agent:design', state: 'working', job: 'Orbital for [email removed]', updated_by: 'admin' } });
    expect(validateStatusWrite({ kind: 'agent', agent: 'mallory', state: 'working' }, NOW, 'admin').ok).toBe(false);
    expect(validateStatusWrite({ kind: 'agent', agent: 'design', state: 'merged' }, NOW, 'admin').ok).toBe(false);
    expect(validateStatusWrite({ kind: 'item', id: '../x', phase: 'eric' }, NOW, 'admin').ok).toBe(false);
    expect(validateStatusWrite({ kind: 'item', id: 'pr-2731', phase: 'eric', pr: '#2731', approve: true, say: 'merge #2731' }, NOW, 'admin')).toMatchObject({ ok: true, row: { key: 'item:pr-2731', data: { pr: '#2731', approve: true } } });
    expect(validateStatusWrite({ kind: 'batch', items: [{ pr: '#1' }, { pr: 'bad' }] }, NOW, 'admin')).toMatchObject({ ok: true, row: { data: { items: [{ pr: '#1', note: null }] } } });
    // a writer cannot mark a batch approved: the field is dropped and the state is always pending
    const b = validateStatusWrite({ kind: 'batch', items: [{ pr: '#1' }], approved: true }, NOW, 'admin');
    expect(b).toMatchObject({ ok: true, row: { state: 'pending' } });
    expect((b as { row: { data: Record<string, unknown> } }).row.data).not.toHaveProperty('approved');
    expect(validateStatusWrite({ kind: 'sql', q: 'drop table' }, NOW, 'admin').ok).toBe(false);
  });
  it('an optional agent name is stored only after it is sanitized', () => {
    const named = validateStatusWrite({ kind: 'agent', agent: 'reviewerA', state: 'working', name: '  Max: Reviewer A  ' }, NOW, 'admin');
    expect(named).toMatchObject({ ok: true, row: { key: 'agent:reviewerA', data: { name: 'Max: Reviewer A' } } });
    const messy = validateStatusWrite({ kind: 'agent', agent: 'agent4', state: 'idle', name: '<b>Max</b>\nfor a@b.com' }, NOW, 'admin');
    expect(messy).toMatchObject({ ok: true, row: { data: { name: 'Max for [email removed]' } } });
    expect(sanitizeAgentName('!!!')).toBeNull();
    expect(sanitizeAgentName(12)).toBeNull();
    const omitted = validateStatusWrite({ kind: 'agent', agent: 'reviewerB', state: 'idle', name: '<<<>>>' }, NOW, 'admin');
    expect(omitted).toMatchObject({ ok: true, row: { data: {} } });
    expect((omitted as { row: { data: Record<string, unknown> } }).row.data).not.toHaveProperty('name');
    expect(sanitizeAgentName('x'.repeat(80))!.length).toBe(60);
  });
});

describe('ORBITAL_RELEASE_CHAT_URL allowlist', () => {
  const GROK = 'grokbot://app/v1/agent?id=121e2a5a-87af-4448-b68d-9c23e81524e7';
  it('accepts https://claude.ai/ and the Grok Bot deep link', () => {
    expect(allowedReleaseChatUrl('https://claude.ai/chat/abc-123')).toBe('https://claude.ai/chat/abc-123');
    expect(allowedReleaseChatUrl('https://claude.ai/')).toBe('https://claude.ai/');
    expect(allowedReleaseChatUrl(GROK)).toBe(GROK);
  });
  it('the state gather uses this allowlist and not a claude.ai-only prefix', () => {
    const src = readFileSync(join(__dirname, 'sources.ts'), 'utf8');
    expect(src).toMatch(/releaseChatUrl: allowedReleaseChatUrl\(process\.env\.ORBITAL_RELEASE_CHAT_URL\)/);
    expect(src).not.toMatch(/claude\\.ai/);
  });
  it('refuses other schemes, hosts, and extra grokbot parameters', () => {
    for (const bad of [
      null, undefined, '', '   ',
      'javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,hi', 'vbscript:msg', 'file:///etc/passwd',
      'http://claude.ai/chat/1', 'https://claude.ai', 'https://evil.example/claude.ai/',
      'https://claude.ai.evil.com/chat', 'https://user:pass@claude.ai/chat/1',
      'https://claude.ai/chat/1\njavascript:alert(1)', 'https://claude.ai/chat/%0ajavascript:alert(1)',
      'grokbot://evil', 'grokbot://app/v1/other?id=121e2a5a-87af-4448-b68d-9c23e81524e7',
      'grokbot://app/v1/agent?id=not-a-uuid',
      `${GROK}&next=1`, `${GROK}#frag`, 'grokbot://javascript/alert(1)',
    ]) expect(allowedReleaseChatUrl(bad as string)).toBeNull();
  });
});

describe('client code never carries a secret', () => {
  const read = (p: string) => readFileSync(join(__dirname, '../../..', p), 'utf8');
  it('the page and scene read no env, token or service key, and call only the admin state route', () => {
    for (const f of ['src/app/admin/orbital/page.tsx', 'src/app/admin/orbital/orbital-scene.js']) {
      const src = read(f);
      expect(src, f).not.toMatch(/process\.env|GITHUB_TOKEN|SERVICE_ROLE|supabase|ADMIN_PASSWORD|ghp_|github_pat_/i);
      expect(src, f).not.toMatch(/session_[A-Za-z0-9]{10,}/); // no hard-coded chat session link in the public repo
    }
    expect(read('src/app/admin/orbital/page.tsx')).not.toMatch(/sources/); // server-only gathering is never imported client-side
    expect(read('src/app/admin/orbital/page.tsx')).toMatch(/'\/api\/admin\/orbital\/state'/);
    expect(read('src/app/admin/orbital/page.tsx')).not.toMatch(/\?password=/); // never in a URL
  });
  it('the scene loads three.js only from pinned CDN URLs with SRI', () => {
    const src = read('src/app/admin/orbital/orbital-scene.js');
    const urls = [...src.matchAll(/\['(https:\/\/[^']+\.js)', '(sha384-[^']+)'\]/g)];
    expect(urls.length).toBe(8);
    for (const [, u] of urls) expect(u).toMatch(/three(\.js\/r128|@0\.128\.0)\//);
  });
});

describe('shipped tab and in_prod from one compare', () => {
  it('New York day start is DST-correct', () => {
    expect(nyDayStart(Date.parse('2026-11-29T12:00:00Z'))).toBe('2026-11-29T00:00:00-05:00'); // EST
    expect(nyDayStart(Date.parse('2026-07-04T03:00:00Z'))).toBe('2026-07-03T00:00:00-04:00'); // 23:00 EDT the day before
  });
  it('shipped counts pass through; an unavailable count stays unavailable (shown as "—"), never 0', () => {
    const s = buildState(base({ shipped: { today: unavailable('GitHub search: GitHub HTTP 403'), d7: 361, d30: 668, reverts_30d: 0, today_starts_at: '2026-11-29T00:00:00-05:00' } }));
    expect(s.shipped).toMatchObject({ today: { unavailable: true }, d7: 361, reverts_30d: 0 });
    expect(buildState(base({ shipped: unavailable('GitHub down') })).shipped).toMatchObject({ unavailable: true });
    expect(buildState(base()).github_mode).toBe('anonymous');
  });
  it('one compare decides in_prod for every merge: listed = not live; truncated or diverged = unknown', () => {
    expect(inProdFromProdCompare('identical', null, 'a')).toBe(true);
    expect(inProdFromProdCompare('behind', null, 'a')).toBe(true);
    expect(inProdFromProdCompare('ahead', new Set(['b']), 'a')).toBe(true);
    expect(inProdFromProdCompare('ahead', new Set(['a']), 'a')).toBe(false);
    expect(inProdFromProdCompare('ahead', null, 'a')).toBeNull(); // list truncated
    expect(inProdFromProdCompare('diverged', null, 'a')).toBeNull();
    expect(inProdFromProdCompare(null, null, 'a')).toBeNull();
  });
  it('the scene shows "—" for an unknown shipped count and never prints 0 for it', () => {
    const src = readFileSync(join(__dirname, '../../..', 'src/app/admin/orbital/orbital-scene.js'), 'utf8');
    expect(src).toMatch(/typeof v === 'number' && isFinite\(v\) \? String\(v\) : '—'/); // v10's cnt()
    expect(src).toMatch(/shipped_today_et: num\(sh\.today\)/); // the server counts feed the ops panel
    expect(src).not.toMatch(/'Request changes'|sendToAgent4\(c, text\)/); // no send buttons on the hosted page
  });
});

describe('orbital_status is never approval evidence', () => {
  const root = join(__dirname, '../../..');
  it('the board never reports a batch approved, whatever is stored', () => {
    const s = buildState(base({ status: [{ key: 'batch', kind: 'batch', state: 'approved', job: 'Morning batch', data: { items: [{ pr: '#1', note: null }], approved: true, say: 'merge batch' }, updated_at: NOW, updated_by: 'admin' }] }));
    expect(s.batch).toMatchObject({ approved: false, say: 'merge batch' });
  });
  it('the scene says it is waiting for Eric in the chat with Max (Grok Bot)', () => {
    expect(readFileSync(join(root, 'src/app/admin/orbital/orbital-scene.js'), 'utf8')).toMatch(/Waiting for Eric\\u2019s approval in your chat with Max \(Grok Bot\)/);
  });
  it('no file outside Orbital reads orbital_status (release tooling never uses it as approval)', () => {
    const files = execFileSync('git', ['ls-files', 'src', 'scripts'], { cwd: root, encoding: 'utf8' }).split('\n').filter((f) => /\.(ts|tsx|js|mjs)$/.test(f));
    const readers = files.filter((f) => !/^src\/(lib\/orbital|app\/api\/admin\/orbital|app\/admin\/orbital)\//.test(f) && readFileSync(join(root, f), 'utf8').includes('orbital_status'));
    expect(readers).toEqual([]);
  });
});

describe('schema facts (tested against the migrations)', () => {
  const mig = (f: string) => readFileSync(join(__dirname, '../../..', 'supabase/migrations', f), 'utf8');
  it('the 24h alert-fires count uses a column ops_alert_fires really has', async () => {
    const { ALERT_FIRES_TIME_COLUMN } = await import('./sources');
    const table = mig('20261129_ops_alert_fires.sql').match(/CREATE TABLE IF NOT EXISTS public\.ops_alert_fires \(([\s\S]*?)\n\);/)![1]!;
    expect(table).toMatch(new RegExp(`^\\s*${ALERT_FIRES_TIME_COLUMN}\\s+timestamptz`, 'm'));
    expect(table).not.toMatch(/^\s*created_at\s/m);
  });
  it('orbital_status forces RLS and grants nothing to anon/authenticated/PUBLIC', () => {
    const m = mig('20261129_orbital_status.sql');
    expect(m).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(m).toMatch(/FORCE ROW LEVEL SECURITY/);
    for (const r of ['PUBLIC', 'anon', 'authenticated']) expect(m).toMatch(new RegExp(`REVOKE ALL ON public\\.orbital_status FROM ${r};`));
    expect(m).not.toMatch(/GRANT [^;]* TO (anon|authenticated|PUBLIC)/);
  });
});

describe('GitHub-derived stations', () => {
  it('appear on the board; a newer status row wins; an older one does not', () => {
    const gs = { design: { state: 'working', job: '#2761 Release train follow-ups', updated: '2026-11-29T11:50:00.000Z', prs: [2761], source: 'github' as const } };
    expect(buildState(base({ githubStations: gs })).agents.design).toMatchObject({ state: 'working', source: 'github' });
    const older = { key: 'agent:design', kind: 'agent' as const, state: 'idle', job: 'old', data: {}, updated_at: '2026-11-29T10:00:00.000Z', updated_by: 'admin' };
    expect(buildState(base({ githubStations: gs, status: [older] })).agents.design).toMatchObject({ state: 'working', source: 'github' });
    const newer = { ...older, state: 'blocked', job: 'waiting on Eric', updated_at: '2026-11-29T11:55:00.000Z' };
    expect(buildState(base({ githubStations: gs, status: [newer] })).agents.design).toMatchObject({ state: 'blocked', source: 'status' });
  });
  it('unavailable GitHub stations leave stations absent ("No report"), never invented', () => {
    const a = buildState(base({ githubStations: unavailable('GitHub commits: HTTP 403') })).agents;
    expect(Object.keys(a).sort()).toEqual(['agent4', 'local', 'reviewerA', 'reviewerB', 'watcher']); // only honest labels
    for (const k of ['agent4', 'local', 'reviewerA', 'reviewerB', 'watcher']) expect(a[k]).toMatchObject({ state: null, job: 'Work not visible on GitHub \u2014 reported by Max (Grok Bot)' });
    // a committing station seen on GitHub keeps its real work, not the label
    const seen = buildState(base({ githubStations: { agent4: { state: 'working', job: '#1 x', updated: NOW, prs: [1], source: 'github' as const } } })).agents;
    expect(seen.agent4).toMatchObject({ state: 'working', job: '#1 x' });
  });
});

describe('work queue from GitHub (no writer needed)', () => {
  const op = (n: number, verify: 'success' | 'failure' | 'pending' | 'missing' | 'unknown') => ({ number: n, title: `PR ${n}`, draft: true, head_sha: 'h' + n, verify, updated_at: NOW });
  it('open PRs become items: checks / review / queue (unknown said so), never "eric" or approved', () => {
    const s = buildState(base({ open: [op(1, 'success'), op(2, 'failure'), op(3, 'pending'), op(4, 'unknown'), op(5, 'missing')], prStation: { 1: 'design' } }));
    const by = Object.fromEntries(s.items.map((i) => [i.pr, i]));
    expect(by['#1']).toMatchObject({ phase: 'review', station: 'design', source: 'github', approve: false, why: 'verify green; approval is tracked with Max (Grok Bot)' });
    expect(by['#2']!.phase).toBe('checks');
    expect(by['#3']!.phase).toBe('checks');
    expect(by['#4']).toMatchObject({ phase: 'queue', why: 'verify not read (anonymous GitHub mode)' });
    expect(by['#5']).toMatchObject({ phase: 'queue', why: 'no verify run yet' });
    expect(s.items.some((i) => i.phase === 'eric')).toBe(false);
    expect(openPrPhase(op(9, 'unknown'), 'token').why).toBe('verify unknown');
  });
  it('merged PRs are live when production contains them, release otherwise; a status item for the same PR wins', () => {
    const s = buildState(base({
      merged: [{ number: 7, title: 'a', merged_at: NOW, merge_sha: 'm', in_prod: true }, { number: 8, title: 'b', merged_at: NOW, merge_sha: 'n', in_prod: false }],
      open: [op(9, 'success')],
      status: [{ key: 'item:pr-9', kind: 'item', state: 'eric', job: 'x', data: { pr: '#9', title: 'x', approve: true, say: 'merge #9' }, updated_at: NOW, updated_by: 'admin' }],
    }));
    const by = Object.fromEntries(s.items.map((i) => [i.pr, i]));
    expect(by['#7']!.phase).toBe('live');
    expect(by['#8']!.phase).toBe('release');
    expect(by['#9']).toMatchObject({ phase: 'eric', source: 'status' });
    expect(s.items.filter((i) => i.pr === '#9')).toHaveLength(1);
  });
});

describe('an empty orbital_status never renders 0 or "Nothing waiting"', () => {
  it('needs_you_reported is false for an empty or missing table and true only with a fresh Release Bay batch row', () => {
    expect(buildState(base({ status: [] })).needs_you_reported).toBe(false);
    expect(buildState(base({ status: unavailable('orbital_status table missing') })).needs_you_reported).toBe(false);
    const batch = (at: string) => ({ key: 'batch', kind: 'batch' as const, state: 'pending', job: 'Morning batch', data: { items: [] }, updated_at: at, updated_by: 'agent4' });
    expect(buildState(base({ status: [batch('2026-11-29T11:00:00.000Z')] })).needs_you_reported).toBe(true);
    expect(buildState(base({ status: [batch('2026-11-27T11:00:00.000Z')] })).needs_you_reported).toBe(false); // stale heartbeat
  });
  it('the scene guards every "needs you" surface with NEEDS_REPORTED and never prints 0 or "Nothing waiting" unreported', () => {
    const src = readFileSync(join(__dirname, '../../..', 'src/app/admin/orbital/orbital-scene.js'), 'utf8');
    expect(src).toMatch(/NEEDS_REPORTED = s\.needs_you_reported === true/);
    expect(src).toMatch(/gl\.textContent = NA\.plaqueText\(WAITING, batch\)/); // plaque: "Not reported" when unreported (needs-alert.unit.test.ts)
    expect(src).toMatch(/getElementById\('cEric'\)\.textContent = n == null \? '\\u2014' : String\(n\)/); // header Needs you
    expect(src).toMatch(/set\('riDesk', NEEDS_REPORTED \?/);
    expect(src).toMatch(/!NEEDS_REPORTED \? NOT_REPORTED : list\.length/); // approval checkpoint
    expect(src).not.toMatch(/'No work on the feed\.'/);
  });
});

describe('labels show current work and push age, never blank', () => {
  it('the scene puts short work text plus "pushed N min ago" on the label and the full text on hover; unknown keeps its job text', () => {
    const src = readFileSync(join(__dirname, '../../..', 'src/app/admin/orbital/orbital-scene.js'), 'utf8');
    expect(src).toMatch(/const fullJob = st === 'unknown' \? \(\(a && a\.job\) \|\| why \|\| 'No report'\)/);
    expect(src).toMatch(/' \\u00b7 pushed ' \+ relAgo\(a\.updated\)/);
    expect(src).toMatch(/fullJob\.length > 44 \? fullJob\.slice\(0, 43\)/);
    // the age leads the visible line, so a clipped line loses the end of the title, never the age
    expect(src).toMatch(/\(ago \? relAgo\(a\.updated\) \+ ' \\u00b7 ' : ''\) \+ shortJob/);
    // the work line is ALWAYS visible under the name (v10 hid .job until hover); compact (narrow) may still hide it
    expect(src).toMatch(/\.lab3d\.ship \.job\{display:block;flex-basis:100%/);
    expect(src).toMatch(/\.lab3d\.gate\{transform:translate\(-50%,190%\) !important\}/); // plaque sits below the gate
    expect(src).toMatch(/lab\.title = agentName\(id\) \+ ': ' \+ fullJob \+ ago/);
    expect(src).not.toMatch(/\bjobTxt\b/); // the renamed variable must be gone everywhere (it crashed the scene)
  });
});

describe('writer-token rows are reported, never verified', () => {
  const ch = (key: string, kind: 'agent' | 'item' | 'batch', state: string, data: Record<string, unknown> = {}) => ({ key, kind, state, job: 'Reviewing #2778', data, updated_at: NOW, updated_by: 'release-bay-writer' });
  it('agents and items from the token carry source channel; items say so; the batch heartbeat still flips Needs you', () => {
    const s = buildState(base({ status: [ch('agent:reviewerB', 'agent', 'working'), ch('item:pr-1', 'item', 'eric', { pr: '#1', title: 'x', approve: true, say: 'merge #1' }), ch('batch', 'batch', 'pending', { items: [] })] }));
    expect(s.agents.reviewerB).toMatchObject({ state: 'working', source: 'channel' });
    expect(s.items.find((i) => i.pr === '#1')).toMatchObject({ phase: 'eric', source: 'channel', why: expect.stringMatching(/^Reported via Max \(Grok Bot\), not verified/) });
    expect(s.needs_you_reported).toBe(true);
    expect(s.batch).toMatchObject({ approved: false });
  });
  it('the scene labels channel rows and sends approvals to Max (Grok Bot)', () => {
    const src = readFileSync(join(__dirname, '../../..', 'src/app/admin/orbital/orbital-scene.js'), 'utf8');
    expect(src).toMatch(/via \? 'via Max \(Grok Bot\) \\u00b7 ' : ''/);
    expect(src).toMatch(/reported via Max \(Grok Bot\), not verified/);
    expect(src).toMatch(/NA\.plaqueText\(WAITING, batch\)/); // "N waiting · approve with Max (Grok Bot)" (needs-alert.js)
    expect(readFileSync(join(__dirname, '../../..', 'src/app/admin/orbital/needs-alert.js'), 'utf8')).toMatch(/waiting \u00b7 approve with Max \(Grok Bot\)/);
    expect(src).toMatch(/reported for your decision \\u2014 approve with Max \(Grok Bot\)/);
    expect(src).toMatch(/agent4: 'Max \(Grok Bot\)', design: 'Design & Output', local: 'Claude Local', watcher: 'Watcher', reviewerA: 'Max: Reviewer A', reviewerB: 'Max: Reviewer B'/);
    expect(src).toMatch(/const agentName = \(id\) => \(agents\[id\] && agents\[id\]\.name\) \|\|/);
    expect(src).toMatch(/paste this in your chat with Max \(Grok Bot\)/);
    expect(src).toMatch(/Release approvals are typed in your chat with Max \(Grok Bot\)/);
    expect(src).not.toMatch(/Release Bay/);
    expect(src).not.toMatch(/need your decision`/);
  });
  it('a sanitized name on a status row is what the board shows for that station', () => {
    const row = validateStatusWrite({ kind: 'agent', agent: 'reviewerA', state: 'working', job: 'reading #1', name: 'Max: Reviewer A' }, NOW, 'release-bay-writer');
    if (!row.ok) throw new Error(row.error);
    const s = buildState(base({ status: [row.row] }));
    expect(s.agents.reviewerA).toMatchObject({ name: 'Max: Reviewer A', source: 'channel', state: 'working' });
  });
});
