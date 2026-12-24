/**
 * "Full & Open" in the customer's own words limits every list to unreserved work, even when the model leaves it out
 * of the tool call. Signed-in run 5 at 0baba1f2 (2026-12-24, "What IT contracts are there that are Full & Open?"):
 * gpt-4o called find_opportunities with query "IT" and no set_aside, so all three lists came back unfiltered (280 open,
 * 4,647 coming back, 357 coming soon) with small-business, 8(a) and SDVOSB rows, and a blank set-aside was presented
 * as "no set-aside, allowing for Full & Open".
 *
 * The path under test is the chat route's own: the customer's words (compileIntent) -> the model's arguments after
 * enforceIntent -> the find_opportunities plan (mcpDiscoveryInput + mcpDiscoveryPolicy) -> each list's set-aside
 * filter run on real SQL. Which rows count as unreserved comes from the canonical labeller (classifySetAside), never
 * from the code under test. A blank set-aside is unknown, so it is never returned as Full & Open.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { compileIntent, enforceIntent } from './intent-compiler';
import { buildDiscoveryPlan, contextFor, type Op } from '@/lib/discovery/plan';
import { opSql, SqlParams, type ColumnTypes } from '@/lib/discovery/sql';
import { mcpDiscoveryInput, mcpDiscoveryPolicy, type FindOpportunitiesInput } from '@/lib/opportunities/find-opportunities';
import { setAsideFilterCodes } from '@/lib/opportunities/map-data';
import { classifySetAside } from '@/lib/beginner/labels';

const NOW = new Date('2026-03-02T12:00:00Z');
const CTX = contextFor(NOW);
const TYPES: ColumnTypes = { set_aside_code: 'text', set_aside_description: 'text', set_aside_type: 'text', set_aside_enriched: 'text' };
const isSetAsideOp = (o: Op) => (o.op === 'or' ? /set_aside/.test(o.expr) : /set_aside/.test((o as { col?: string }).col ?? ''));

// Labels as they are stored (run 5's own rows among them). [id, code, description]
const NOTICES: Array<[string, string | null, string | null]> = [
  ['none-code', 'NONE', 'No Set aside used'],
  ['sba', 'SBA', 'Total Small Business Set-Aside (FAR 19.5)'],
  ['8a', '8A', '8(a) Set-Aside (FAR 19.8)'],
  ['sdvosb', 'SDVOSBC', 'Service-Disabled Veteran-Owned Small Business (SDVOSB) Set-Aside (FAR 19.14)'],
  ['blank', null, null],
];
// [id, set_aside_type, set_aside_enriched]
const RECOMPETES: Array<[string, string | null, string | null]> = [
  ['full-open', null, 'Full & Open'],
  ['sb-total', null, 'SB-Total'],
  ['8a', null, '8(a)'],
  ['blank', null, null],
];
const FORECASTS: Array<[string, string | null]> = [
  ['full-and-open', 'Full and Open'],
  ['unrestricted', 'Full and Open/Unrestricted'],
  ['small-business', 'Small Business'],
  ['sdvosb', 'Service Disabled Veteran Owned Small Business Set-Aside'],
  ['blank', null],
];

const db = new PGlite();
beforeAll(async () => {
  await db.exec('CREATE TABLE notices (id text primary key, set_aside_code text, set_aside_description text)');
  for (const r of NOTICES) await db.query('INSERT INTO notices VALUES ($1, $2, $3)', r);
  await db.exec('CREATE TABLE recompetes (id text primary key, set_aside_type text, set_aside_enriched text)');
  for (const r of RECOMPETES) await db.query('INSERT INTO recompetes VALUES ($1, $2, $3)', r);
  await db.exec('CREATE TABLE forecasts (id text primary key, set_aside_type text)');
  for (const r of FORECASTS) await db.query('INSERT INTO forecasts VALUES ($1, $2)', r);
});

async function admitted(table: string, ops: Op[], extra: string[] = [], extraVals: string[] = []): Promise<string[]> {
  const p = new SqlParams();
  const where = [...ops.filter(isSetAsideOp).map((o) => opSql(o, TYPES, p)), ...extra.map((c) => c.replace(/\$X(\d+)/g, (_, i) => p.bind(extraVals[Number(i)], 'text')))].join(' AND ') || 'TRUE';
  const res = await db.query<{ id: string }>(`SELECT id FROM ${table} WHERE ${where} ORDER BY id`, p.values);
  return res.rows.map((r) => r.id);
}

/** The customer's question and the model's raw arguments, through the chat route's enforcement, to each list's rows. */
async function askedAs(question: string, modelArgs: FindOpportunitiesInput) {
  const enforced = enforceIntent('find_opportunities', JSON.stringify(modelArgs), compileIntent(question, NOW));
  const args = JSON.parse(enforced.args) as FindOpportunitiesInput;
  const p = buildDiscoveryPlan(mcpDiscoveryInput(args, null), mcpDiscoveryPolicy(args), CTX);
  const mapSetAside = p.horizons.open.mapFilters.setAside;
  const codes = mapSetAside ? [...new Set(String(mapSetAside).split(',').flatMap((k) => setAsideFilterCodes(k.trim()) ?? [k.trim()]))] : [];
  const openExtra = codes.length ? [`set_aside_code IN (${codes.map((_, i) => `$X${i}`).join(', ')})`] : [];
  return {
    args,
    enforced,
    open: await admitted('notices', p.horizons.open.ops, openExtra, codes),
    comingBack: await admitted('recompetes', p.horizons.recompete.ops),
    comingSoon: await admitted('forecasts', p.horizons.forecast.ops),
  };
}

const unreserved = {
  open: NOTICES.filter(([, c, d]) => classifySetAside(c) === 'open' || classifySetAside(d) === 'open').map(([id]) => id).sort(),
  comingBack: RECOMPETES.filter(([, , e]) => classifySetAside(e) === 'open').map(([id]) => id).sort(),
  comingSoon: FORECASTS.filter(([, t]) => classifySetAside(t) === 'open').map(([id]) => id).sort(),
};

// Run 5's call: query "IT", no set_aside.
const RUN5_ARGS: FindOpportunitiesInput = { query: 'IT', limit_per_horizon: 25 };

describe('"Full & Open" in the question, missing from the tool call', () => {
  it('the labeller fixture is meaningful: every list holds unreserved, reserved and blank rows', () => {
    for (const k of ['open', 'comingBack', 'comingSoon'] as const) expect(unreserved[k].length).toBeGreaterThan(0);
    expect(unreserved.open).not.toContain('blank');
    expect(unreserved.comingBack).not.toContain('blank');
    expect(unreserved.comingSoon).not.toContain('blank');
  });

  for (const question of [
    'What IT contracts are there that are Full & Open?',
    'what IT contracts are full and open',
    'Show me full-and-open IT work',
  ]) {
    it(`"${question}" returns only unreserved work on all three lists, never blank rows`, async () => {
      const r = await askedAs(question, RUN5_ARGS);
      expect(r.open).toEqual(unreserved.open);
      expect(r.comingBack).toEqual(unreserved.comingBack);
      expect(r.comingSoon).toEqual(unreserved.comingSoon);
    });
  }

  it('the customer is told the limit came from their words', async () => {
    const r = await askedAs('What IT contracts are there that are Full & Open?', RUN5_ARGS);
    expect(r.enforced.applied.join(' ')).toMatch(/full (and|&) open/i);
  });

  it('a set_aside the model did send is never replaced', async () => {
    const r = await askedAs('What IT contracts are there that are Full & Open?', { query: 'IT', set_aside: 'SB' });
    expect(r.args.set_aside).toBe('SB');
  });

  it('a question that does not ask for full and open leaves the call as the model sent it', async () => {
    for (const q of ['What IT contracts are there?', 'Is this contract not full and open?', 'Which IT contracts are non full and open?']) {
      const enforced = enforceIntent('find_opportunities', JSON.stringify(RUN5_ARGS), compileIntent(q, NOW));
      expect(JSON.parse(enforced.args)).toEqual(RUN5_ARGS);
    }
  });
});

describe('Buy American behaves as it did at 0baba1f2', () => {
  // Run 5's Buy American call put the words in the query; a set_aside value of "Buy American" filters nothing.
  for (const args of [{ query: 'IT Buy American', limit_per_horizon: 25 }, { query: 'IT', set_aside: 'Buy American', limit_per_horizon: 25 }] as FindOpportunitiesInput[]) {
    it(`question "Buy American IT contracts" with ${JSON.stringify(args)}: the call is unchanged and no list is limited`, async () => {
      const r = await askedAs('What IT contracts are there that are Buy American?', args);
      expect(r.args).toEqual(args);
      expect(r.open).toEqual(NOTICES.map(([id]) => id).sort());
      expect(r.comingBack).toEqual(RECOMPETES.map(([id]) => id).sort());
      expect(r.comingSoon).toEqual(FORECASTS.map(([id]) => id).sort());
    });
  }
});
