import { describe, expect, it } from 'vitest';
import { buildState, validateStatusWrite, type Gathered, type StatusRow } from './state';
import { WRITER_ACTOR } from './writer-token';
import { macApproval, needsTotal } from '../../app/admin/orbital/needs-alert.js';

// End to end, the exact shape the Mac executor posts: POST /api/admin/orbital/status
// {"kind":"agent","agent":"local","state":"waiting","job":"ERIC: …"} → row key agent:local → state.agents.local → needsTotal.
const NOW = '2026-11-30T10:00:00.000Z';
const base = (status: StatusRow[]): Gathered => ({
  now: NOW, prodSha: 'p'.repeat(40), open: [], merged: [], cron: { runs: 10, failures: 0, by_job: [] }, credentialHealth: null,
  openIncidents: 0, alertFires24h: 0, status, releaseChatUrl: null, githubMode: 'anonymous',
  shipped: { today: 1, d7: 1, d30: 1, reverts_30d: 0, today_starts_at: '2026-11-30T00:00:00-05:00' },
});
const post = (body: Record<string, unknown>, at = NOW) => {
  const r = validateStatusWrite(body, at, WRITER_ACTOR);
  if (!r.ok) throw new Error(r.error);
  return r.row as StatusRow;
};
const ask = { kind: 'agent', agent: 'local', state: 'waiting', job: 'ERIC: allow JOB 7 on the Mac — npm ci' };

describe('Mac prompt, end to end (validateStatusWrite → buildState → needsTotal)', () => {
  it('the executor’s post is stored as agent:local and counts as one item needing Eric', () => {
    const row = post(ask);
    expect(row.key).toBe('agent:local');
    const s = buildState(base([row]));
    expect(s.agents.local).toMatchObject({ state: 'waiting', job: ask.job, source: 'channel' });
    expect(macApproval(s.agents, Date.parse(NOW))).toBe('pending');
    expect(needsTotal(s, Date.parse(NOW))).toBe(1);
  });
  it('once the step runs ("working"), nothing is waiting and the count is unknown again, not 0', () => {
    const s = buildState(base([post({ ...ask, state: 'working', job: 'running JOB 7' })]));
    expect(macApproval(s.agents, Date.parse(NOW))).toBe('none');
    expect(needsTotal(s, Date.parse(NOW))).toBeNull();
  });
  it('a request older than 60 minutes is stale, not a live alert', () => {
    const s = buildState(base([post(ask, '2026-11-30T08:30:00.000Z')]));
    expect(macApproval(s.agents, Date.parse(NOW))).toBe('stale');
    expect(needsTotal(s, Date.parse(NOW))).toBeNull();
  });
  it('the old `key` shape is rejected by the validator, so it can never half-work', () => {
    expect(validateStatusWrite({ kind: 'agent', key: 'local', state: 'waiting', job: 'ERIC: x' }, NOW, WRITER_ACTOR).ok).toBe(false);
  });
});
