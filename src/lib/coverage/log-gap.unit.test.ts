import { describe, it, expect, vi, beforeEach } from 'vitest';
import { logCoverageGaps, gapIncrements, normalizeGapToken, REDACTED, MAX_GAPS_PER_CALL, __resetCoverageLoggerForTests } from './log-gap';

const okClient = () => ({ rpc: vi.fn().mockResolvedValue({ data: null, error: null }) });

beforeEach(() => __resetCoverageLoggerForTests());

describe('normalizeGapToken — privacy screen', () => {
  it('normalizes case, punctuation and spacing', () => {
    expect(normalizeGapToken('  u.s. Agency for   International Development ')).toBe('U S AGENCY FOR INTERNATIONAL DEVELOPMENT');
    expect(normalizeGapToken('noaa')).toBe('NOAA');
  });
  it('redacts anything that could be personal', () => {
    expect(normalizeGapToken('someone@example.com')).toBe(REDACTED);
    expect(normalizeGapToken('call me 555-123-4567')).toBe(REDACTED);
    expect(normalizeGapToken('x'.repeat(81))).toBe(REDACTED);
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

  it('no gaps → no database call', async () => {
    const c = okClient();
    await logCoverageGaps('forecast', 'mcp', [], c);
    await logCoverageGaps('forecast', 'mcp', undefined, c);
    expect(c.rpc).not.toHaveBeenCalled();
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
    await logCoverageGaps('forecast', 'mcp', g, missing);
    expect(missing.rpc).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('sends no identity: the payload keys are exactly the counter key', async () => {
    const c = okClient();
    await logCoverageGaps('forecast', 'maps', [{ requested: 'someone@example.com', reason: 'unresolved_publisher' }], c);
    const payload = c.rpc.mock.calls[0][1];
    expect(Object.keys(payload).sort()).toEqual(['p_domain', 'p_gap_kind', 'p_hits', 'p_reason', 'p_surface', 'p_token']);
    expect(payload.p_token).toBe(REDACTED);
  });
});
