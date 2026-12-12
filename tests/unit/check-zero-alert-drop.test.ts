/**
 * scripts/check-zero-alert-drop.mjs edge cases (Codex on #2775, issue #3068):
 *  1. A day with no daily alert rows yet must still run the requested --email lookup.
 *  2. The address an operator copies from a mixed-case alert_log.user_email row must find that row
 *     (and a mixed-case address still finds a lowercase row).
 *  3. Both documented argument orders pick the same day and address.
 */
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- plain .mjs script helper, no type declarations
import { parseZeroAlertArgs, runZeroAlertCheck, emailSpellings } from '../../scripts/lib/zero-alert-check.mjs';

type Row = { user_email: string; alert_date: string; alert_type: string; error_message: string | null; opportunities_count: number; delivery_status: string; sent_at: string | null };

/** A tiny stand-in for the Supabase client: only the calls the script makes. */
function fakeSb(rows: Row[]) {
  const calls: string[] = [];
  const from = (_table: string) => {
    let filters: Array<(r: Row) => boolean> = [];
    let head = false;
    let limit = Infinity;
    const b: Record<string, unknown> = {
      select(_cols: string, opts?: { head?: boolean }) { head = !!opts?.head; return b; },
      eq(k: keyof Row, v: unknown) { calls.push(`eq:${String(k)}`); filters.push((r) => r[k] === v); return b; },
      in(k: keyof Row, vs: unknown[]) { calls.push(`in:${String(k)}=${vs.join(',')}`); filters.push((r) => vs.includes(r[k])); return b; },
      order() { return b; },
      limit(n: number) { limit = n; return b; },
      then(res: (v: unknown) => unknown) {
        const hit = rows.filter((r) => filters.every((f) => f(r)));
        filters = [];
        return Promise.resolve(head ? { count: hit.length, error: null } : { data: hit.slice(0, limit), error: null }).then(res);
      },
    };
    return b;
  };
  return { sb: { from }, calls };
}

const NOW = new Date('2026-12-11T12:00:00Z');
const OLD_ROW: Row = { user_email: 'Customer.Name@Example.com', alert_date: '2026-12-01', alert_type: 'daily', error_message: null, opportunities_count: 7, delivery_status: 'sent', sent_at: '2026-12-01T11:30:00Z' };

describe('parseZeroAlertArgs', () => {
  it('reads the day and the address in either documented order', () => {
    const a = parseZeroAlertArgs(['2026-07-19', '--email=x@example.com'], NOW);
    const b = parseZeroAlertArgs(['--email=x@example.com', '2026-07-19'], NOW);
    expect(a).toEqual({ target: '2026-07-19', email: 'x@example.com' });
    expect(b).toEqual(a);
  });
  it('defaults to yesterday (UTC) and keeps the address exactly as typed', () => {
    expect(parseZeroAlertArgs(['--email= Mixed.Case@Example.com '], NOW)).toEqual({ target: '2026-12-10', email: 'Mixed.Case@Example.com' });
    expect(parseZeroAlertArgs([], NOW)).toEqual({ target: '2026-12-10', email: null });
  });
});

describe('runZeroAlertCheck', () => {
  it('runs the --email lookup even when the day has no rows yet', async () => {
    const { sb } = fakeSb([OLD_ROW]);
    const out: string[] = [];
    const code = await runZeroAlertCheck({ sb, argv: ['2026-12-10', '--email=Customer.Name@Example.com'], now: NOW, log: (s: string) => out.push(s) });
    expect(code).toBe(0);
    const text = out.join('\n');
    expect(text).toMatch(/NO ROWS YET/);
    expect(text).toMatch(/2026-12-01\s+count=\s*7\s+sent/);
  });
  it('finds a mixed-case alert_log row from the address copied out of it, and a lowercase row from a mixed-case address', async () => {
    const lower = { ...OLD_ROW, user_email: 'other.person@example.com', alert_date: '2026-12-02' };
    for (const [typed, day] of [['Customer.Name@Example.com', '2026-12-01'], ['Other.Person@Example.com', '2026-12-02']]) {
      const { sb, calls } = fakeSb([OLD_ROW, lower]);
      const out: string[] = [];
      await runZeroAlertCheck({ sb, argv: [`--email=${typed}`, '2026-12-01'], now: NOW, log: (s: string) => out.push(s) });
      expect(out.join('\n')).toMatch(new RegExp(`${day}\\s+count=`));
      expect(calls.some((c) => c.startsWith('in:user_email='))).toBe(true);
    }
    expect(emailSpellings('A@B.com')).toEqual(['A@B.com', 'a@b.com']);
    expect(emailSpellings('a@b.com')).toEqual(['a@b.com']);
  });
  it('reports a missing address as no rows, never as a crash', async () => {
    const { sb } = fakeSb([OLD_ROW]);
    const out: string[] = [];
    await runZeroAlertCheck({ sb, argv: ['--email=nobody@example.com'], now: NOW, log: (s: string) => out.push(s) });
    expect(out.join('\n')).toMatch(/no alert_log rows for this address/);
  });
});
