/**
 * DATA CORE INVENTORY MODEL — the pure half of /admin/data-inventory.
 *
 * The route measures; this file decides what the measurements MEAN. It is pure (no
 * I/O) so every semantic rule below is unit-tested against fixtures rather than
 * trusted.
 *
 * WHY IT EXISTS (audit: tasks/data-inventory-audit-2026-09-26.md). The previous page
 * had real live counts and exact arithmetic, and was still wrong:
 *   - the 203,761 "semantic-indexed" rows were rows OF the SAM corpus, added a second
 *     time to the headline — and 55,328 of them were empty-array "nothing to embed"
 *     sentinels, not vectors at all;
 *   - 38,064 recompete rows the product never serves were counted as recompetes;
 *   - 82,017 vendor POCs were counted as "decision makers";
 *   - 445 GovInfo GAO testimonies dated 1993-2000 — WITHHELD from customers — were
 *     labelled exclusive current GAO intelligence;
 *   - "46 distinct sources" counted label strings (SAM.gov appeared six times, OpenAI
 *     twice), and IG / CRS / NDAA were listed as if they were living feeds.
 *
 * THE CONTRACT. Every dataset declares ONE kind, and the kind decides what it may do:
 *
 *   source_corpus        — records we hold that came from an upstream. The ONLY kind
 *                          that enters the source-record totals.
 *   derived_intelligence — records we built from other records (contacts extracted
 *                          from notices, claims derived from GAO reports, decoded
 *                          offices). Real, but not additional underlying records.
 *   derived_index        — a representation of records we already count (vectors,
 *                          chunks). NEVER a record count.
 *   static_manual        — hand-authored / file-bundled. No producer, no clock.
 *   passthrough          — fetched live, not persisted. NEVER a record count.
 */

import { classifyGaoFreshness, type GaoClocks } from '@/lib/institute/source-clocks';
import type { LaggardDebt } from '@/lib/awards-ingest/laggard-debt';

export type DatasetKind =
  | 'source_corpus'
  | 'derived_intelligence'
  | 'derived_index'
  | 'static_manual'
  | 'passthrough';

export type FreshnessState =
  | 'CURRENT'
  | 'STALE'
  | 'UNREACHABLE'
  | 'STATIC'
  | 'MANUAL'
  | 'PASSTHROUGH'
  | 'UNKNOWN';

export type SurfaceState = 'customer_readable' | 'internal_only' | 'withheld' | 'passthrough';

export interface CountPart {
  label: string;
  count: number | null;
  note?: string;
}

export interface ScheduledRun {
  at: string;
  status: string | null;
  httpStatus: number | null;
}

/**
 * Whether a scheduled collector has demonstrated it recurs on its own.
 * A manual refresh proves the code works; it does not prove the SCHEDULE works.
 */
export type RecurrenceState =
  | 'proven'                 // a scheduled run after the last manual refresh returned 2xx
  | 'ran_status_unrecorded'  // a scheduled run after it reported success but no HTTP status (#1593)
  | 'no_terminal_status'     // the latest run was dispatched and never recorded an outcome
  | 'not_yet_reproven'       // no scheduled run since the last manual refresh
  | 'failed'                 // the latest scheduled run failed
  | 'disabled'               // the cron row exists but is disabled
  | 'unscheduled'            // no cron_jobs row at all
  | 'unknown';

/** cron_job_runs statuses that mean "sent, outcome never written" — not a failure. */
const NON_TERMINAL = new Set(['dispatched', 'running', 'started', 'pending']);

export interface ScheduleTruth {
  job: string;
  cron: string | null;
  enabled: boolean | null;
  lastScheduledRun: ScheduledRun | null;
  /** A control-plane poll with no scheduled run at that time — i.e. a manual refresh. */
  lastManualRefresh: string | null;
  nextScheduled: string | null;
  recurrence: RecurrenceState;
}

export interface InstanceFreshness {
  sourceKey: string;
  state: FreshnessState;
  sourceState: string | null;
  interventionState: string | null;
  heldPopulation: number | null;
  lastDataAdvance: string | null;
}

export interface Freshness {
  state: FreshnessState;
  /**
   * Structured ingest health where a producer publishes its own clocks (today: the award
   * warehouse). Kept separate from `detail` so a visual can plot lag without parsing prose.
   */
  ingest?: { status: string; sourceAgeDays: number | null; runAgeDays: number | null; staleAfterDays: number };
  /** Open uncovered-laggard-cohort debt recorded by a failed weekly award ingest (#3142). Absent when none is open. */
  laggardDebt?: LaggardDebt;
  /** The data's own clock (last advance / last sync / file date). null = unknown. */
  asOf: string | null;
  /** Which clock `asOf` and `state` were read from — never implied. */
  basis: string;
  detail?: string;
  schedules?: ScheduleTruth[];
  instances?: InstanceFreshness[];
}

export interface CustomerSurface {
  state: SurfaceState;
  /** MCP tool names. Guarded against the live tool registry by a unit test. */
  tools: string[];
  /** In-app surfaces that are not MCP tools. */
  app?: string[];
  note?: string;
}

/**
 * A reference to a source that appears only as PROSE inside curated claims (e.g.
 * "per a GAO report…" in a hand-written pain point). `livingRecords` is how many
 * source documents of that type Mindy actually holds — 0 means the attribution is
 * not backed by any held document.
 */
export interface ProseAttribution {
  label: string;
  claims: number;
  livingRecords: number | null;
}

export interface InventoryDataset {
  key: string;
  label: string;
  kind: DatasetKind;
  /** Rows physically held. null = unmeasured (never a guessed 0). Passthrough is always null. */
  stored: number | null;
  /**
   * What ONE row is. 'transaction' (e.g. the USASpending award warehouse, one row per
   * award modification) is not semantically comparable to a notice, a forecast or a
   * report, so it is totalled SEPARATELY from owned source records. Default 'record'.
   */
  grain?: 'record' | 'transaction';
  unit: string;
  /** Rows a customer surface can actually read, when that differs from `stored`. */
  served?: { count: number | null; label: string; excluded: CountPart[] };
  breakdown?: CountPart[];
  /**
   * What this dataset adds to the persisted-source totals. Only a
   * source_corpus may be non-zero (enforced by computeTotals). null = unmeasured.
   */
  headlineContribution: number | null;
  headlineNote?: string;
  freshness: Freshness;
  surface: CustomerSurface;
  /** Upstream publisher ids (keys of UPSTREAM_PUBLISHERS). Empty for internal corpora. */
  upstreams: string[];
  provenance: string;
  /**
   * Keys of the datasets this one is BUILT FROM (derived intelligence and indexes only).
   * Drives the transformation view; a test asserts every key exists. Not a claim that
   * every parent record flows into the child.
   */
  derivedFrom?: string[];
  proseAttributions?: ProseAttribution[];
  note?: string;
}

// ── Upstream publishers ────────────────────────────────────────────────────────
//
// A "source" is an UPSTREAM PUBLISHER / AUTHORITATIVE FEED — the organisation whose
// data we persist. It is NOT a label, a processing step (DoDAAC decode), a tool
// (OpenAI embeddings), or a second name for the same publisher. SAM opportunities,
// SOW text, descriptions, special notices and notice POCs are ONE publisher.
//
// Forecast issuers are added at request time from the measured `source_agency`
// values (see countUpstreamPublishers); they are publishers in their own right.
export const UPSTREAM_PUBLISHERS: Record<string, { name: string; kind: 'external' | 'internal' }> = {
  sam_gov: { name: 'SAM.gov (GSA IAE) — opportunities, notices, POCs, entities', kind: 'external' },
  usaspending: { name: 'USASpending.gov (Treasury) — awards, recipients', kind: 'external' },
  gao: { name: 'U.S. GAO — reports RSS', kind: 'external' },
  govinfo: { name: 'GovInfo (GPO) — historical GAO collection', kind: 'external' },
  congress_gov: { name: 'Congress.gov (Library of Congress) — bills, laws, committee reports', kind: 'external' },
  dla_dibbs: { name: 'DLA DIBBS', kind: 'external' },
  grants_gov: { name: 'Grants.gov', kind: 'external' },
  nih_reporter: { name: 'NIH RePORTER', kind: 'external' },
  darpa: { name: 'DARPA BAA', kind: 'external' },
  nsf_sbir: { name: 'NSF SBIR/STTR', kind: 'external' },
  sbir_gov: { name: 'SBIR.gov (SBA) — DoD topics', kind: 'external' },
  omb: { name: 'OMB budget request + agency CBJs', kind: 'external' },
  gsa_calc: { name: 'GSA CALC+', kind: 'external' },
  sec_edgar: { name: 'SEC EDGAR', kind: 'external' },
  federal_register: { name: 'Federal Register', kind: 'external' },
  jsearch: { name: 'JSearch (RapidAPI) — aggregated private-sector job postings', kind: 'external' },
  usajobs: { name: 'USAJobs (OPM) — federal job postings', kind: 'external' },
  govcon_giants: { name: 'GovCon Giants (internal teaching, podcast, proposal corpus)', kind: 'internal' },
};

export interface UpstreamCount {
  /** External publishers behind at least one persisted, non-empty dataset. */
  persisted: string[];
  /** Forecast issuing agencies with ≥1 held row (each is a publisher). */
  forecastIssuers: string[];
  /** External publishers reached only live (never persisted). */
  passthroughOnly: string[];
  /** Internal corpora — ours, not an upstream. Reported separately, never added. */
  internal: string[];
  /** persisted ∪ forecast issuers — the headline "upstream publishers" figure. */
  total: number;
}

/**
 * Count upstream publishers from what the inventory actually holds. A publisher
 * behind a dataset with 0 held rows (e.g. NSF SBIR) does not count as contributing.
 */
export function countUpstreamPublishers(
  datasets: InventoryDataset[],
  forecastIssuers: string[],
): UpstreamCount {
  const persisted = new Set<string>();
  const passthrough = new Set<string>();
  const internal = new Set<string>();
  for (const d of datasets) {
    for (const u of d.upstreams) {
      const pub = UPSTREAM_PUBLISHERS[u];
      if (!pub) continue;
      if (pub.kind === 'internal') { internal.add(u); continue; }
      if (d.kind === 'passthrough') { passthrough.add(u); continue; }
      if ((d.stored ?? 0) > 0) persisted.add(u);
    }
  }
  // Per-source slices of one dataset (research funding) can hold 0 rows while the
  // dataset overall is non-empty — the route passes those publishers via `upstreams`
  // only when their own slice is non-empty.
  for (const p of persisted) passthrough.delete(p);
  const issuers = [...new Set(forecastIssuers)].sort();
  return {
    persisted: [...persisted].sort(),
    forecastIssuers: issuers,
    passthroughOnly: [...passthrough].sort(),
    internal: [...internal].sort(),
    total: persisted.size + issuers.length,
  };
}

// ── Totals ─────────────────────────────────────────────────────────────────────

export interface InventoryTotals {
  /**
   * PRIMARY: Σ record-grain source_corpus contributions. Per-dataset counts — datasets are
   * NOT deduplicated against each other, so this is a sum, never a "unique" claim.
   */
  ownedSourceRecords: number;
  /** SECONDARY: Σ transaction-grain source_corpus contributions (the award warehouse). */
  transactionRows: number;
  /** TOTAL: ownedSourceRecords + transactionRows — persisted source ROWS of mixed grain. */
  persistedSourceRows: number;
  /** Source corpora whose contribution could not be measured — the totals are a floor. */
  unmeasuredSources: string[];
  /** Σ derived_intelligence stored — built FROM the sources; never in the source totals. */
  derivedRecords: number;
  /** Σ static_manual stored. */
  staticRecords: number;
  /** Σ derived_index stored — representations of records already counted. */
  indexedRepresentations: number;
  /** Number of passthrough capabilities (never a record count). */
  passthroughCapabilities: number;
}

export function computeTotals(datasets: InventoryDataset[]): InventoryTotals {
  const sum = (pred: (d: InventoryDataset) => boolean, pick: (d: InventoryDataset) => number | null) =>
    datasets.filter(pred).reduce((s, d) => s + (pick(d) ?? 0), 0);
  const isSource = (d: InventoryDataset) => d.kind === 'source_corpus';
  const isTxn = (d: InventoryDataset) => d.grain === 'transaction';
  const ownedSourceRecords = sum((d) => isSource(d) && !isTxn(d), (d) => d.headlineContribution);
  const transactionRows = sum((d) => isSource(d) && isTxn(d), (d) => d.headlineContribution);
  return {
    ownedSourceRecords,
    transactionRows,
    persistedSourceRows: ownedSourceRecords + transactionRows,
    unmeasuredSources: datasets.filter((d) => isSource(d) && d.headlineContribution == null).map((d) => d.key),
    derivedRecords: sum((d) => d.kind === 'derived_intelligence', (d) => d.stored),
    staticRecords: sum((d) => d.kind === 'static_manual', (d) => d.stored),
    indexedRepresentations: sum((d) => d.kind === 'derived_index', (d) => d.stored),
    passthroughCapabilities: datasets.filter((d) => d.kind === 'passthrough').length,
  };
}

/**
 * Structural invariants. The route returns these violations rather than throwing,
 * and the unit test asserts the real route produces none.
 */
export function inventoryViolations(datasets: InventoryDataset[]): string[] {
  const v: string[] = [];
  const keys = new Set<string>();
  for (const d of datasets) {
    if (keys.has(d.key)) v.push(`${d.key}: duplicate key`);
    keys.add(d.key);
    if (d.kind !== 'source_corpus' && d.headlineContribution) {
      v.push(`${d.key}: ${d.kind} may not contribute to the source-record totals`);
    }
    if (d.kind === 'passthrough') {
      if (d.stored !== null) v.push(`${d.key}: passthrough must not report a stored count`);
      if (d.freshness.state !== 'PASSTHROUGH') v.push(`${d.key}: passthrough freshness must be PASSTHROUGH`);
      if (d.surface.state !== 'passthrough') v.push(`${d.key}: passthrough surface must be passthrough`);
    }
    if (d.kind === 'source_corpus' && d.headlineContribution != null && d.stored != null
        && d.headlineContribution > d.stored) {
      v.push(`${d.key}: headline contribution exceeds stored rows`);
    }
    if (d.grain === 'transaction' && d.kind !== 'source_corpus') {
      v.push(`${d.key}: transaction grain is only meaningful on a source corpus`);
    }
    if ((d.kind === 'derived_intelligence' || d.kind === 'derived_index') && d.derivedFrom === undefined) {
      v.push(`${d.key}: a ${d.kind} dataset must declare derivedFrom (use [] when built from a live API)`);
    }
    if (d.surface.state === 'withheld' && d.surface.tools.length > 0) {
      v.push(`${d.key}: a withheld dataset cannot list customer tools`);
    }
  }
  const known = new Set(datasets.map((d) => d.key));
  for (const d of datasets) {
    for (const parent of d.derivedFrom ?? []) {
      if (!known.has(parent)) v.push(`${d.key}: derivedFrom references unknown dataset ${parent}`);
    }
  }
  return v;
}

// ── Freshness ──────────────────────────────────────────────────────────────────

/** Control-plane `source_state` → display state. Unrecognised → UNKNOWN, never CURRENT. */
export function mapSourceState(sourceState: string | null | undefined): FreshnessState {
  switch (sourceState) {
    case 'current':
    case 'upstream_quiet': // healthy: we checked, the publisher has nothing new
      return 'CURRENT';
    case 'content_stale':
      return 'STALE';
    case 'unreachable':
      return 'UNREACHABLE';
    default:
      return 'UNKNOWN';
  }
}

/**
 * Display freshness for one control-plane instance — refuses false greens.
 *
 * Measured 2026-11-18: dibbs_dla_flat_files / sam_opportunities_sam_gov /
 * grants_gov_api / forecast_dhs_apfs / forecast_doe_osbp all stored
 * source_state=current with NULL last_verified_ingest AND last_data_advance
 * while DIBBS sync was disabled. `current` without an advancement clock is
 * UNKNOWN; a disabled producer can never read CURRENT (STALE at best).
 *
 * Distinguishes last-attempt (scheduleTruth / last_poll) from last-real-data
 * (last_data_advance / last_verified_ingest) — this function only grants CURRENT
 * when a data clock exists.
 */
/**
 * One rule for every surface: a disabled collector is never CURRENT.
 * A recent last_verified_ingest does not override a disabled producer.
 */
export function freshnessStateForCollector(
  state: FreshnessState,
  producerEnabled: boolean | null | undefined,
): FreshnessState {
  if (producerEnabled === false && state === 'CURRENT') return 'STALE';
  return state;
}

export const DISABLED_COLLECTOR_WARNING =
  'Collector is disabled. A past ingest does not make this feed current.';

export function honestInstanceState(input: {
  sourceState: string | null | undefined;
  lastVerifiedIngest?: string | null;
  lastDataAdvance?: string | null;
  producerEnabled?: boolean | null;
}): FreshnessState {
  if (input.producerEnabled === false) {
    return freshnessStateForCollector(mapSourceState(input.sourceState), false);
  }
  const mapped = mapSourceState(input.sourceState);
  if (mapped === 'CURRENT') {
    const hasProof = Boolean(input.lastVerifiedIngest || input.lastDataAdvance);
    if (!hasProof) return 'UNKNOWN';
  }
  return mapped;
}

const SEVERITY: FreshnessState[] = ['UNREACHABLE', 'STALE', 'UNKNOWN', 'CURRENT'];

/** A multi-feed dataset is only as fresh as its worst feed — never averaged away. */
export function worstState(states: FreshnessState[]): FreshnessState {
  for (const s of SEVERITY) if (states.includes(s)) return s;
  return 'UNKNOWN';
}

/**
 * Corpus tile for a dataset that is several feeds.
 *
 * UNREACHABLE only when every monitored feed is unreachable (or the only
 * non-dead feeds are UNKNOWN — we have not proved anything is alive).
 * A living feed (CURRENT or STALE) beside an unreachable sibling is STALE:
 * the dead feed is named in the tile detail, and the corpus is not painted
 * as if the stored rows cannot be read. Never CURRENT while any feed is
 * unreachable. Never a zero.
 */
export function corpusFreshness(states: FreshnessState[]): FreshnessState {
  if (!states.length) return 'UNKNOWN';
  const living = states.some((s) => s === 'CURRENT' || s === 'STALE');
  const dead = states.some((s) => s === 'UNREACHABLE');
  if (dead && !living) return 'UNREACHABLE';
  if (dead && living) return 'STALE';
  return worstState(states);
}

export function summarizeStates(states: FreshnessState[]): string {
  const counts = new Map<FreshnessState, number>();
  for (const s of states) counts.set(s, (counts.get(s) ?? 0) + 1);
  return SEVERITY.filter((s) => counts.has(s)).map((s) => `${counts.get(s)} ${s.toLowerCase()}`).join(' · ');
}

/**
 * Contractor + federal job postings.
 *
 * Federal openings on /jobs and search_govcon_jobs are a live USAJobs read
 * (Eric, 2026-11-09) whenever the persisted mirror is empty or has no
 * last_seen_at. That path is live, not stale, and a mirror of 0 is not the
 * customer job count. A mirror that is actually serving keeps its data clock.
 */
export function classifyJobPostingHealth(input: {
  held: number | null;
  asOf: string | null;
  cadenceHours: number;
  now: Date;
}): {
  state: FreshnessState;
  stored: number | null;
  headlineContribution: number | null;
  basis: string;
  detail: string;
  mirrorRows: number | null;
} {
  const serving = input.held != null && input.held > 0 && !!input.asOf;
  if (!serving) {
    const detail = input.held == null
      ? 'Persisted mirror unmeasured. That is not zero jobs.'
      : input.held === 0
        ? 'Persisted mirror holds 0 rows. Customers are not shown that as the job count; federal openings are read live.'
        : 'Persisted mirror has rows but no last_seen_at. Customer federal jobs stay the live query.';
    return {
      state: 'PASSTHROUGH',
      stored: null,
      headlineContribution: null,
      basis: 'Customer federal jobs are a live USAJobs query (6h cache) via /jobs and search_govcon_jobs. The persisted mirror is not the serving clock.',
      detail,
      mirrorRows: input.held,
    };
  }
  return {
    state: timestampState(input.asOf, input.cadenceHours, input.now),
    stored: input.held,
    headlineContribution: input.held,
    basis: 'MAX(contractor_job_postings.last_seen_at)',
    detail: 'Persisted mirror is serving. The live USAJobs read remains the fallback when this mirror is empty.',
    mirrorRows: input.held,
  };
}

/**
 * DoD SBIR/STTR health. A down source is UNREACHABLE (degraded). A failed
 * count is UNKNOWN, never a manufactured zero. The collector stays enabled.
 */
export function classifyDodSbirHealth(input: {
  held: number | null;
  httpStatus: number | null;
  runStatus: string | null;
}): { state: FreshnessState; detail: string } {
  const down = input.httpStatus === 503
    || input.httpStatus === 502
    || input.runStatus === 'error';
  if (down) {
    const held = input.held == null
      ? 'Held count unmeasured — not zero.'
      : input.held === 0
        ? 'dod_sbir_topics holds 0 rows.'
        : `${input.held} held rows were not advanced.`;
    return {
      state: 'UNREACHABLE',
      detail: `DoD topic source degraded (DSIP public list, then sbir.gov). ${held} sync-dod-sbir stays enabled; do not park it.`,
    };
  }
  if (input.held == null) {
    return { state: 'UNKNOWN', detail: 'Held count unmeasured — not zero.' };
  }
  if (input.held === 0) {
    return {
      state: 'UNKNOWN',
      detail: '0 rows measured and no degraded run is on record. An empty corpus is not a current feed.',
    };
  }
  return {
    state: 'UNKNOWN',
    detail: 'Rows are held. A missing synced_at clock is not current.',
  };
}

/**
 * Source-backed pain points follow the GAO collector's three clocks.
 * last_evidence_at moves only when a new claim is inserted, so a 24-hour
 * cadence on that column calls a quiet, healthy day stale.
 * A missing poll is UNKNOWN. A failed poll is UNREACHABLE. A poll older than
 * the collector window is STALE. A quiet publication stretch stays CURRENT.
 */
export function classifySourcedClaimsFreshness(input: {
  clocks: GaoClocks | null;
  pollFailed: boolean;
  evidenceAt: string | null;
  now: Date;
}): { state: FreshnessState; asOf: string | null; basis: string; detail: string } {
  const judged = classifyGaoFreshness({
    clocks: input.clocks,
    now: input.now.toISOString(),
    pollFailed: input.pollFailed,
  });
  const evidence = input.evidenceAt
    ? `Newest claim recorded ${input.evidenceAt}. That timestamp is not the collector clock.`
    : 'No claim timestamp is on file. That is not zero claims.';
  const source = input.clocks?.lastSourceAdvance
    ? `Newest observed publication date is ${input.clocks.lastSourceAdvance}.`
    : 'No publication date is on file.';
  const basis = 'institute-gao-sync last poll, newest GAO publication date, and newest claim. A missing poll is unknown, not stale and not zero.';
  if (input.pollFailed) {
    return {
      state: 'UNREACHABLE',
      asOf: input.clocks?.lastPoll ?? null,
      basis,
      detail: `The latest collector run failed. ${evidence}`,
    };
  }
  if (judged.status === 'unmeasured') {
    return {
      state: 'UNKNOWN',
      asOf: null,
      basis,
      detail: `The collector clock was not read. ${evidence}`,
    };
  }
  if (judged.status === 'ingest_broken') {
    return {
      state: input.clocks?.lastPoll ? 'STALE' : 'UNREACHABLE',
      asOf: input.clocks?.lastPoll ?? null,
      basis,
      detail: input.clocks?.lastPoll
        ? `Last poll ${input.clocks.lastPoll} is outside the collector window. ${source} ${evidence}`
        : `The collector poll failed. ${evidence}`,
    };
  }
  return {
    state: 'CURRENT',
    asOf: input.clocks?.lastPoll ?? null,
    basis,
    detail: judged.status === 'upstream_quiet'
      ? `The collector is polling. GAO has not published inside the quiet window. ${source} ${evidence}`
      : `The collector polled and the publication date is inside the quiet window. ${source} ${evidence}`,
  };
}

/**
 * Freshness from a data timestamp and the producer's cadence. With no known cadence
 * the age cannot be judged, so the state is UNKNOWN (the date is still shown).
 */

export function timestampState(
  asOf: string | null,
  cadenceHours: number | null,
  now: Date,
): FreshnessState {
  if (!asOf) return 'UNKNOWN';
  if (cadenceHours == null) return 'UNKNOWN';
  const ageH = (now.getTime() - new Date(asOf).getTime()) / 3_600_000;
  if (!Number.isFinite(ageH)) return 'UNKNOWN';
  // Two missed cycles (plus an hour of dispatcher jitter) before we call it stale.
  return ageH <= cadenceHours * 2 + 1 ? 'CURRENT' : 'STALE';
}

/**
 * Next fire time for the simple numeric crons this repo registers
 * ("M H * * *" daily, "M H * * D" weekly). Anything else → null (not guessed).
 */
export function nextCronRun(expr: string | null, from: Date): string | null {
  if (!expr) return null;
  const m = expr.trim().match(/^(\d{1,2}) (\d{1,2}) \* \* (\*|\d)$/);
  if (!m) return null;
  const minute = Number(m[1]);
  const hour = Number(m[2]);
  const dow = m[3] === '*' ? null : Number(m[3]) % 7;
  for (let add = 0; add <= 8; add++) {
    const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate() + add, hour, minute));
    if (d.getTime() <= from.getTime()) continue;
    if (dow !== null && d.getUTCDay() !== dow) continue;
    return d.toISOString();
  }
  return null;
}

/**
 * Build the schedule truth for one cron job.
 *
 * `lastPoll` is the control plane's most recent poll. When it is LATER than the last
 * scheduled run (by more than a few minutes), something other than the scheduler
 * polled — a manual refresh. A manual refresh does not re-prove the schedule.
 */
export function scheduleTruth(input: {
  job: string;
  cron: string | null;
  enabled: boolean | null;
  lastScheduledRun: ScheduledRun | null;
  lastPoll: string | null;
  now: Date;
}): ScheduleTruth {
  const { job, cron, enabled, lastScheduledRun: run, lastPoll, now } = input;
  const runMs = run ? new Date(run.at).getTime() : null;
  const pollMs = lastPoll ? new Date(lastPoll).getTime() : null;
  const MANUAL_GAP_MS = 30 * 60 * 1000;
  const lastManualRefresh =
    pollMs != null && (runMs == null || pollMs - runMs > MANUAL_GAP_MS) ? lastPoll : null;

  let recurrence: RecurrenceState = 'unknown';
  if (cron == null && enabled == null) {
    recurrence = 'unscheduled';
  } else if (enabled === false) {
    recurrence = 'disabled';
  } else if (!run) {
    recurrence = 'not_yet_reproven';
  } else if (lastManualRefresh) {
    recurrence = 'not_yet_reproven';
  } else if (run.status && NON_TERMINAL.has(run.status)) {
    recurrence = 'no_terminal_status';
  } else if (run.status && run.status !== 'success') {
    recurrence = 'failed';
  } else if (run.httpStatus != null && run.httpStatus >= 200 && run.httpStatus < 300) {
    recurrence = 'proven';
  } else if (run.httpStatus != null) {
    recurrence = 'failed';
  } else if (run.status === 'success') {
    recurrence = 'ran_status_unrecorded';
  }

  return {
    job,
    cron,
    enabled,
    lastScheduledRun: run,
    lastManualRefresh,
    nextScheduled: enabled === false ? null : nextCronRun(cron, now),
    recurrence,
  };
}

// ── Registry debt ──────────────────────────────────────────────────────────────

export interface RegistryDebt {
  where: string;
  claimed: number;
  measured: number;
}

/**
 * The control plane (data_sources.record_count / data_source_instances.held_population)
 * carries its own counts. Where one disagrees with what this page just measured by
 * more than 1%, it is reported as DEBT — the page never adopts the registry figure.
 */
export function registryDebt(
  pairs: Array<{ where: string; claimed: number | null | undefined; measured: number | null | undefined }>,
): RegistryDebt[] {
  const out: RegistryDebt[] = [];
  for (const p of pairs) {
    if (p.claimed == null || p.measured == null) continue;
    const base = Math.max(p.measured, 1);
    if (Math.abs(p.claimed - p.measured) / base > 0.01) {
      out.push({ where: p.where, claimed: p.claimed, measured: p.measured });
    }
  }
  return out;
}

// ── Static files ───────────────────────────────────────────────────────────────

/**
 * Last-changed dates for bundled static datasets that carry no date of their own.
 * Guarded by a unit test against `git log -1` for each file, so this cannot drift
 * silently. (agency-budget-data.json carries its own `lastUpdated` and is read from
 * the file instead.)
 */
export const STATIC_FILE_AS_OF = {
  'src/data/agency-pain-points.json': '2026-12-04',
} as const;
