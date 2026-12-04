import { describe, expect, it } from 'vitest';
import { incidentUpdate, parseIncidentArgs } from './incident-cli';

describe('incident CLI', () => {
  it('parses list / ack / fix and refuses a fix without a market-assassin PR URL', () => {
    expect(parseIncidentArgs([])).toEqual({ cmd: 'list' });
    expect(parseIncidentArgs(['ack', 'ops:credential:sam'])).toEqual({ cmd: 'ack', key: 'ops:credential:sam', go: false });
    expect(parseIncidentArgs(['ack', 'ops:credential:sam', '--go'])).toEqual({ cmd: 'ack', key: 'ops:credential:sam', go: true });
    expect(parseIncidentArgs(['fix', 'ops:url:https://getmindy.ai/x', 'https://github.com/ecoffie/market-assassin/pull/12'])).toMatchObject({ cmd: 'fix', pr: 'https://github.com/ecoffie/market-assassin/pull/12', go: false });
    expect(() => parseIncidentArgs(['fix', 'ops:x', 'https://github.com/other/repo/pull/1'])).toThrow(/PR URL/);
    expect(() => parseIncidentArgs(['resolve', 'ops:x'])).toThrow(/unknown command/);
  });
  it('ack touches only an OPEN ops-alert incident (the watchdog would re-open its own); fix only sets fix_pr, never resolves', () => {
    const ack = incidentUpdate({ cmd: 'ack', key: 'ops:a', go: true });
    expect(ack.sql).toMatch(/source = 'ops-alert' AND status = 'open'/);
    const fix = incidentUpdate({ cmd: 'fix', key: 'ops:a', pr: 'https://github.com/ecoffie/market-assassin/pull/1', go: true });
    expect(fix.sql).toMatch(/SET fix_pr = \$2/);
    expect(fix.sql).not.toMatch(/resolved/);
    expect(fix.values).toEqual(['ops:a', 'https://github.com/ecoffie/market-assassin/pull/1']);
  });
});
