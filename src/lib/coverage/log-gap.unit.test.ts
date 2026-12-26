import { describe, it, expect, vi, beforeEach } from 'vitest';

const afterCalls = vi.hoisted(() => ({ n: 0, scope: true }));
vi.mock('next/server', () => ({
  after: vi.fn(() => { if (!afterCalls.scope) throw new Error('after() outside a request scope'); afterCalls.n++; }),
}));
import { missedKeyToken, saveMissedKey, logCoverageGaps, gapIncrements, normalizeGapToken, REDACTED, MAX_GAPS_PER_CALL, REQUEST_ROW, servedReason, marketWideMatches, requestGapRows, withoutDemandLogging, __resetCoverageLoggerForTests } from './log-gap';

const okClient = () => ({ rpc: vi.fn().mockResolvedValue({ data: null, error: null }) });

beforeEach(() => { __resetCoverageLoggerForTests(); afterCalls.n = 0; afterCalls.scope = true; });

describe('normalizeGapToken — privacy screen', () => {
  it('normalizes case, punctuation and spacing', () => {
    expect(normalizeGapToken('  u.s. Agency for   International Development ')).toBe('U S AGENCY FOR INTERNATIONAL DEVELOPMENT');
    expect(normalizeGapToken('noaa')).toBe('NOAA');
  });
  it('redacts anything that could be personal', () => {
    expect(normalizeGapToken('someone@example.com')).toBe(REDACTED);
    expect(normalizeGapToken('call me 555-123-4567')).toBe(REDACTED);
    expect(normalizeGapToken('x'.repeat(81))).toBe(REDACTED);
    for (const url of ['https://example.com/x', 'www.example.org', 'see acme.com', 'portal.agency.gov']) expect(normalizeGapToken(url), url).toBe(REDACTED);
  });
  it('agency names with dots and slashes are not mistaken for URLs', () => {
    expect(normalizeGapToken('U.S. Marshals Service')).toBe('U S MARSHALS SERVICE');
    expect(normalizeGapToken('Federal Prison System / Bureau of Prisons')).toBe('FEDERAL PRISON SYSTEM / BUREAU OF PRISONS');
  });
  it('redacts phone numbers whatever the separator — non-ASCII hyphens, dots, slashes, spaces (Codex P2 on #3304)', () => {
    for (const phone of [
      '555\u2011123\u20114567',   // non-breaking hyphen
      '555\u2013123\u20134567',   // en dash
      '555\u2014123\u20144567',   // em dash
      '555\u00a0123\u00a04567',   // no-break space
      '555/123/4567', '555.123.4567', '(555) 123 4567', '+1 555 123 4567', 'call 555 123 4567 please',
    ]) {
      expect(normalizeGapToken(phone), JSON.stringify(phone)).toBe(REDACTED);
    }
  });
  it('agency codes with short digit groups are NOT redacted', () => {
    expect(normalizeGapToken('FPI-1542')).toBe('FPI 1542');
    expect(normalizeGapToken('Region 10')).toBe('REGION 10');
    expect(normalizeGapToken('FY2026')).toBe('FY2026');
  });
  it('drops empty input', () => {
    expect(normalizeGapToken('')).toBeNull();
    expect(normalizeGapToken('  ...  ')).toBeNull();
  });
});

describe('gapIncrements', () => {
  it('one increment per distinct (token, reason), deduplicated, bounded', () => {
    const inc = gapIncrements('forecast', 'mcp', [
      { requested: 'NOAA', reason: 'unresolved_publisher' },
      { requested: 'noaa', reason: 'unresolved_publisher' },
      { requested: 'DLA', reason: 'publisher_without_forecasts' },
      { requested: 'bad', reason: 'Not A Slug' },
    ]);
    expect(inc).toEqual([
      { p_domain: 'forecast', p_gap_kind: 'agency', p_token: 'NOAA', p_reason: 'unresolved_publisher', p_surface: 'mcp', p_hits: 1 },
      { p_domain: 'forecast', p_gap_kind: 'agency', p_token: 'DLA', p_reason: 'publisher_without_forecasts', p_surface: 'mcp', p_hits: 1 },
    ]);
    const many = Array.from({ length: 50 }, (_, i) => ({ requested: `AGENCY ${i}`, reason: 'unresolved_publisher' }));
    expect(gapIncrements('forecast', 'mcp', many)).toHaveLength(MAX_GAPS_PER_CALL);
  });
});

describe('logCoverageGaps — fire-and-forget contract', () => {
  it('calls the increment function once per gap', async () => {
    const c = okClient();
    await logCoverageGaps('forecast', 'api_forecasts', [{ requested: 'NOAA', reason: 'unresolved_publisher' }], c);
    expect(c.rpc).toHaveBeenCalledWith('log_coverage_gap', expect.objectContaining({ p_token: 'NOAA', p_surface: 'api_forecasts' }));
  });

  it('every served request is counted once (the gap-rate denominator), with or without gaps', async () => {
    const c = okClient();
    await logCoverageGaps('forecast', 'mcp', [], c);
    await logCoverageGaps('forecast', 'mcp', undefined, c);
    expect(c.rpc).toHaveBeenCalledTimes(2);
    for (const call of c.rpc.mock.calls) expect(call[1]).toMatchObject({ ...REQUEST_ROW, p_surface: 'mcp', p_domain: 'forecast' });
  });
  it('the request row records whether rows were served (fill-rate); an unknown count stays unknown', async () => {
    expect([servedReason(3), servedReason(0), servedReason(null), servedReason(undefined), servedReason(NaN)]).toEqual(['served_rows', 'served_empty', 'served', 'served', 'served']);
    const c = okClient();
    await logCoverageGaps('forecast', 'mcp', [], c, 0);
    await logCoverageGaps('forecast', 'mcp', [], c, 12);
    expect(c.rpc.mock.calls.map((x) => x[1].p_reason)).toEqual(['served_empty', 'served_rows']);
  });
  it('Maps served count includes location-less matches (Codex P2 on #3338); unknown stays unknown', () => {
    expect(marketWideMatches(0, 7)).toBe(7);          // only unmapped matches → rows WERE served
    expect(servedReason(marketWideMatches(0, 7))).toBe('served_rows');
    expect(marketWideMatches(5, 2)).toBe(7);
    expect(marketWideMatches(0, 0)).toBe(0);
    expect(marketWideMatches(4, null)).toBe(4);       // lower bound is enough to say "served rows"
    expect(marketWideMatches(null, 3)).toBe(3);
    expect(marketWideMatches(0, null)).toBeNull();    // could be empty or not: unknown
    expect(marketWideMatches(null, null)).toBeNull();
  });
  it('a request with one gap sends the request row, the gap row, and its once-per-request indicators', async () => {
    const c = okClient();
    await logCoverageGaps('forecast', 'maps', [{ requested: 'NOAA', reason: 'unresolved_publisher' }], c);
    expect(c.rpc.mock.calls.map((x) => `${x[1].p_gap_kind}/${x[1].p_reason}`))
      .toEqual(['request/served', 'agency/unresolved_publisher', 'request_gap/any', 'request_gap/unresolved_publisher']);
  });
  it('two unresolved buyers in ONE request = two demand rows but ONE affected request (Codex P2 on #3338)', async () => {
    const c = okClient();
    await logCoverageGaps('forecast', 'find', [
      { requested: 'NOAA', reason: 'unresolved_publisher' },
      { requested: 'USPTO X', reason: 'unresolved_publisher' },
      { requested: 'AIR FORCE', reason: 'publisher_without_forecasts' },
    ], c);
    const rows = c.rpc.mock.calls.map((x) => x[1]);
    expect(rows.filter((r) => r.p_gap_kind === 'agency')).toHaveLength(3);
    expect(rows.filter((r) => r.p_gap_kind === 'request_gap').map((r) => [r.p_reason, r.p_hits]))
      .toEqual([['any', 1], ['unresolved_publisher', 1], ['publisher_without_forecasts', 1]]);
  });
  it('a request with no gaps writes no request_gap row', () => {
    expect(requestGapRows('forecast', 'mcp', [])).toEqual([]);
  });
  it('inside a request scope the write is handed to after(); outside one it still runs', async () => {
    const c = okClient();
    await logCoverageGaps('forecast', 'mcp', [], c);
    expect(afterCalls.n).toBe(1);
    afterCalls.scope = false;
    await expect(logCoverageGaps('forecast', 'mcp', [], c)).resolves.toBeUndefined();
    expect(c.rpc).toHaveBeenCalledTimes(2);
  });
  it('withoutDemandLogging(): evals and replays never reach the demand log', async () => {
    const c = okClient();
    await withoutDemandLogging(() => logCoverageGaps('forecast', 'find', [{ requested: 'NOAA', reason: 'unresolved_publisher' }], c));
    expect(c.rpc).not.toHaveBeenCalled();
    await logCoverageGaps('forecast', 'find', [], c); // scope ended: logging resumes
    expect(c.rpc).toHaveBeenCalledTimes(1);
  });

  it('never throws or rejects: synchronous throw, rejected promise, error result', async () => {
    const throwing = { rpc: vi.fn(() => { throw new Error('boom'); }) };
    const rejecting = { rpc: vi.fn().mockRejectedValue(new Error('network')) };
    const erroring = { rpc: vi.fn().mockResolvedValue({ error: { code: '500', message: 'x' } }) };
    const g = [{ requested: 'NOAA', reason: 'unresolved_publisher' }];
    for (const c of [throwing, rejecting, erroring]) {
      await expect(logCoverageGaps('forecast', 'mcp', g, c as never)).resolves.toBeUndefined();
    }
  });

  it('turns itself off when the migration is not applied (one warn, then no calls)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const missing = { rpc: vi.fn().mockResolvedValue({ error: { code: 'PGRST202', message: 'Could not find the function' } }) };
    const g = [{ requested: 'NOAA', reason: 'unresolved_publisher' }];
    await logCoverageGaps('forecast', 'mcp', g, missing);
    const firstCall = missing.rpc.mock.calls.length; // request row + gap row + 2 request_gap indicators, sent together
    await logCoverageGaps('forecast', 'mcp', g, missing);
    expect(firstCall).toBe(4);
    expect(missing.rpc).toHaveBeenCalledTimes(4); // nothing more once disabled
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('sends no identity: the payload keys are exactly the counter key', async () => {
    const c = okClient();
    await logCoverageGaps('forecast', 'maps', [{ requested: 'someone@example.com', reason: 'unresolved_publisher' }], c);
    const payload = c.rpc.mock.calls.find((x) => x[1].p_gap_kind === 'agency')![1];
    expect(Object.keys(payload).sort()).toEqual(['p_domain', 'p_gap_kind', 'p_hits', 'p_reason', 'p_surface', 'p_token']);
    expect(payload.p_token).toBe(REDACTED);
  });
});

describe('requestGapRows — one indicator row per reason', () => {
  it('a gap reason that is itself "any" never writes a second "any" row', () => {
    const rows = requestGapRows('forecast', 'mcp', [{ p_reason: 'any' }, { p_reason: 'unresolved_publisher' }, { p_reason: 'unresolved_publisher' }]);
    expect(rows.map((r) => r.p_reason)).toEqual(['any', 'unresolved_publisher']);
  });
  it('no gap → no indicator rows', () => {
    expect(requestGapRows('forecast', 'mcp', [])).toEqual([]);
  });
});

describe('saveMissedKey — a key the copy does not hold is saved for the next ingest', () => {
  it('saves a UEI and an award key as one row each, with no user identity', async () => {
    const db = okClient();
    await saveMissedKey('entity', ' fcjcduzv7rm3 ', 'app', db);
    await saveMissedKey('award', 'CONT_AWD_36C24823P1623_3600_-NONE-_-NONE-', 'mcp', db);
    expect(db.rpc.mock.calls).toEqual([
      ['log_coverage_gap', { p_domain: 'entity', p_gap_kind: 'record', p_token: 'FCJCDUZV7RM3', p_reason: 'not_in_copy', p_surface: 'app', p_hits: 1 }],
      ['log_coverage_gap', { p_domain: 'award', p_gap_kind: 'record', p_token: 'CONT_AWD_36C24823P1623_3600_-NONE-_-NONE-', p_reason: 'not_in_copy', p_surface: 'mcp', p_hits: 1 }],
    ]);
  });
  it('never saves something that could be a name, a phone number or an email', async () => {
    const db = okClient();
    for (const k of ['JOHNQSMITHJR', '555-123-4567', '155512345678', 'someone@example.com', 'Jane Smith', '']) {
      expect(missedKeyToken('award', k), k).toBeNull();
      expect(missedKeyToken('entity', k), k).toBeNull();
      await saveMissedKey('award', k, 'app', db);
    }
    expect(db.rpc).not.toHaveBeenCalled();
  });
  it('a failed write never throws into the request', async () => {
    await expect(saveMissedKey('entity', 'FCJCDUZV7RM3', 'app', { rpc: vi.fn().mockRejectedValue(new Error('down')) })).resolves.toBeUndefined();
  });
});
