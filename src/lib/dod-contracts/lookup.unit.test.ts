/**
 * supabaseDodAwardsSource with a signal: every query carries it (so a time-boxed caller's queries are cancelled when
 * the box runs out); without one, no signal is attached and the query runs as before.
 */
import { describe, it, expect } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { supabaseDodAwardsSource } from './lookup';

function recordingClient(rows: unknown[] = []) {
  const signals: AbortSignal[] = [];
  const query: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'neq', 'overlaps', 'or', 'gte', 'lte', 'ilike', 'order', 'limit']) query[m] = () => query;
  let signal: AbortSignal | undefined;
  query.abortSignal = (s: AbortSignal) => { signal = s; signals.push(s); return query; };
  query.then = (resolve: (v: unknown) => void) => {
    const aborted = () => resolve({ data: null, error: { code: '20', message: 'AbortError' } });
    if (!signal) resolve({ data: rows, error: null });
    else if (signal.aborted) aborted();
    else signal.addEventListener('abort', aborted);
  };
  return { client: { from: () => query } as unknown as SupabaseClient, signals };
}

describe('supabaseDodAwardsSource abort signal', () => {
  it('attaches the signal to every query; an abort cancels it', async () => {
    const { client, signals } = recordingClient();
    const ctl = new AbortController();
    const src = supabaseDodAwardsSource(client, { signal: ctl.signal });
    const byNumber = src.byContractNumbers(['W912DW26FA094'], 10);
    const byText = src.byText!(['W912DW26FA094'], 10);
    const search = src.search({ keyword: 'barracks' }, 10);
    expect(signals).toEqual([ctl.signal, ctl.signal, ctl.signal]);
    ctl.abort();
    await expect(byNumber).rejects.toThrow(/AbortError/);
    await expect(byText).rejects.toThrow(/AbortError/);
    await expect(search).rejects.toThrow(/AbortError/);
  });

  it('without a signal, attaches none and answers as before', async () => {
    const { client, signals } = recordingClient([]);
    expect(await supabaseDodAwardsSource(client).byContractNumbers(['W912DW26FA094'], 10)).toEqual([]);
    expect(signals).toEqual([]);
  });
});
