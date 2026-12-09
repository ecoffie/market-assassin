/**
 * Laggard DEBT record (#3142). When the weekly ingest cannot catch up a laggard cohort (planLaggardCatchUps →
 * `uncovered`), the run already ends non-green BEFORE it stamps the healthy/current clocks. That red run is the only
 * trace, and it scrolls away. This block is the lasting one: a versioned note on the EXISTING data_sources[bq_awards]
 * row, beside the clock and advancement blocks, that the admin inventory reads.
 *
 * Open vs cleared: the record is DEBT only while the clocks have not been stamped since it was written. A later run
 * that catches the cohort up stamps `mergedAt` after `runAt`, which closes it without a second write.
 */

export const LAGGARD_DEBT_BLOCK_VERSION = 1;

export interface LaggardDebtCohort {
  cohort: string;
  reason: string;
  /** The cohort's dense frontier (MAX action_date it is complete through); null = unmeasured. */
  frontier: string | null;
  /** Inclusive size of the span the catch-up would have to pull: [frontier − slack, window start − 1]. null when frontier is unmeasured. */
  daysUncovered: number | null;
  spanFrom: string | null;
  spanTo: string;
}

export interface LaggardDebt {
  runAt: string;
  windowStart: string;
  maxCatchUpDays: number;
  cohorts: LaggardDebtCohort[];
}

const START = '[awards-laggard-debt:v1]';
const END = '[/awards-laggard-debt]';
const PATTERN = /\n?\[awards-laggard-debt:v1\]\n([\s\S]*?)\n\[\/awards-laggard-debt\]\n?/;

const DAY_MS = 86_400_000;
const utc = (day: string) => Date.parse(`${day.slice(0, 10)}T00:00:00Z`);
const shift = (day: string, delta: number) => new Date(utc(day) + delta * DAY_MS).toISOString().slice(0, 10);

export function buildLaggardDebt(input: {
  uncovered: Array<{ cohort: string; reason: string }>;
  laggardMaxes: Record<string, string | null>;
  windowStart: string;
  slackDays: number;
  maxCatchUpDays: number;
  runAt: string;
}): LaggardDebt {
  const spanTo = shift(input.windowStart, -1);
  return {
    runAt: input.runAt,
    windowStart: input.windowStart,
    maxCatchUpDays: input.maxCatchUpDays,
    cohorts: input.uncovered.map((u) => {
      const frontier = input.laggardMaxes[u.cohort] ?? null;
      const spanFrom = frontier ? shift(frontier, -input.slackDays) : null;
      return {
        cohort: u.cohort,
        reason: u.reason,
        frontier,
        daysUncovered: spanFrom ? Math.round((utc(spanTo) - utc(spanFrom)) / DAY_MS) + 1 : null,
        spanFrom,
        spanTo,
      };
    }),
  };
}

export function encodeLaggardDebt(notes: string | null, debt: LaggardDebt): string {
  const rest = (notes ?? '').replace(PATTERN, '\n').trim();
  const block = `${START}\n${JSON.stringify(debt)}\n${END}`;
  return rest ? `${rest}\n\n${block}` : block;
}

export function decodeLaggardDebt(notes: string | null | undefined): LaggardDebt | null {
  const m = notes?.match(PATTERN);
  if (!m) return null;
  try {
    const v = JSON.parse(m[1]) as LaggardDebt;
    return typeof v.runAt === 'string' && Number.isFinite(Date.parse(v.runAt)) && Array.isArray(v.cohorts) && v.cohorts.length > 0 ? v : null;
  } catch { return null; }
}

/** The debt, only while open: no run has stamped its clocks since it was recorded. */
export function openLaggardDebt(
  notes: string | null | undefined,
  clocks: { mergedAt: string } | null,
): LaggardDebt | null {
  const debt = decodeLaggardDebt(notes);
  if (!debt) return null;
  const mergedMs = clocks ? Date.parse(clocks.mergedAt) : NaN;
  if (Number.isFinite(mergedMs) && mergedMs >= Date.parse(debt.runAt)) return null;
  return debt;
}

export function describeLaggardDebt(debt: LaggardDebt): string {
  const parts = debt.cohorts.map((c) =>
    `cohort ${c.cohort} frontier ${c.frontier ?? 'UNMEASURED'}`
    + (c.daysUncovered != null ? `, ${c.daysUncovered} days uncovered (cap ${debt.maxCatchUpDays})` : '')
    + ` — ${c.reason}`);
  return `LAGGARD DEBT: the ${debt.runAt.slice(0, 10)} weekly run could not catch up ${parts.join('; ')}. The run ended non-green and its clocks were not stamped; `
    + 'this stays open until a later run stamps them.';
}

/** The slice of the Supabase client the debt write needs (kept structural so the write is testable with a fake). */
export interface LaggardDebtStore {
  from(table: 'data_sources'): {
    select(columns: 'notes'): { eq(col: 'key', v: 'bq_awards'): { limit(n: 1): { maybeSingle(): PromiseLike<{ data: { notes: string | null } | null; error: { message: string } | null }> } } };
    update(values: { notes: string }): { eq(col: 'key', v: 'bq_awards'): { select(columns: 'key'): { limit(n: 1): { maybeSingle(): PromiseLike<{ data: { key: string } | null; error: { message: string } | null }> } } } };
  };
}

/**
 * Persist the debt block on the EXISTING data_sources[bq_awards] row. Reads the current notes first so the clock and
 * advancement blocks are carried through untouched (encodeLaggardDebt replaces only its own block). Never touches
 * `last_built` or the clock block, so it cannot make a failed run look healthy. Throws when the row is missing or the
 * update touches nothing; the caller logs that and still ends the run non-green.
 */
export async function writeLaggardDebt(store: LaggardDebtStore, debt: LaggardDebt): Promise<void> {
  const { data: row, error: readErr } = await store.from('data_sources').select('notes').eq('key', 'bq_awards').limit(1).maybeSingle();
  if (readErr || !row) throw new Error(readErr?.message || 'data_sources[bq_awards] missing');
  // truncation-ok: one row addressed by its primary key, and the result is only used as "did it touch the row".
  const { data: upd, error: updErr } = await store.from('data_sources').update({ notes: encodeLaggardDebt(row.notes, debt) }).eq('key', 'bq_awards').select('key').limit(1).maybeSingle();
  if (updErr || !upd) throw new Error(updErr?.message || 'laggard debt update touched no row');
}
