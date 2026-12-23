import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'csv-parse/sync';
import { afterAll, describe, expect, it } from 'vitest';

const REPO = process.cwd();
const STUDY = join(REPO, 'docs/research/gao-protest-time');
const temps: string[] = [];
afterAll(() => temps.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** Runs the real score.mts on two decided cases. Network answers are stubbed: every bridge search finds nothing. */
function runScorer(audit: string[], pass?: 'c') {
  const suf = pass ? 'v3' : 'v2';
  const root = mkdtempSync(join(tmpdir(), 'gao-score-')); temps.push(root);
  const study = join(root, 'docs/research/gao-protest-time');
  mkdirSync(study, { recursive: true });
  cpSync(join(REPO, 'scripts/gao-protest-time'), join(root, 'scripts/gao-protest-time'), { recursive: true });
  symlinkSync(join(REPO, 'node_modules'), join(root, 'node_modules'));
  writeFileSync(join(root, 'package.json'), '{"type":"module"}');
  writeFileSync(join(root, 'stub.mjs'), 'globalThis.fetch = async () => new Response(JSON.stringify({ results: [], page_metadata: { hasNext: false } }));');
  const row = (b: string, piid: string) => ({ b_number: b, outcome: 'denied', protester: 'ACME', F: '2024-05-20', F_source: 'stated', D: '2024-08-28', rule: 'office', stratum: 'A', award: { piid, generated_id: piid, recipient: 'ACME' } });
  const act = (date: string, mod: string, end: string) => ({ date, mod, end, actionType: null, description: '' });
  writeFileSync(join(study, `identified-${suf}.json`), JSON.stringify({ rows: [row('B-1', 'GOOD'), row('B-2', 'OTHER')] }));
  writeFileSync(join(study, `history-${suf}.json`), JSON.stringify({
    GOOD: { complete: true, actions: [act('2021-06-30', '0', '2024-06-30')] }, // NO
    OTHER: { complete: true, actions: [act('2021-06-30', '0', '2024-06-30'), act('2024-06-25', 'P1', '2024-09-30')] }, // YES
  }));
  writeFileSync(join(study, 'contract-audit-v3.csv'), ['b_number,piid,verdict', ...audit].join('\n') + '\n');
  const run = spawnSync(process.execPath, ['--import', 'tsx', '--import', './stub.mjs', 'scripts/gao-protest-time/score.mts', ...(pass ? ['--pass', pass] : [])], { cwd: root, encoding: 'utf8' });
  const out = join(study, `score-${suf}.json`);
  const cases = join(study, `cases-${suf}.csv`);
  return { status: run.status, stderr: run.stderr, cases: existsSync(cases) ? readFileSync(cases, 'utf8') : null, score: existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null };
}

describe('study 5 scorer: only a contract audited RIGHT reaches a headline', () => {
  it.each(['WRONG', 'DOUBTFUL'])('leaves out a case whose contract is %s', (verdict) => {
    const { status, stderr, score } = runScorer(['B-1,GOOD,RIGHT', `B-2,OTHER,${verdict}`]);
    expect(status, stderr).toBe(0);
    expect(score).toMatchObject({ decidable: 1, results: { YES: 0, NO: 1 }, rate_any_extension: 0, decided_before_contract_audit: 2 });
  }, 30_000);

  it.each(['WRONG', 'DOUBTFUL'])('keeps a case whose contract is %s in the cohort counts, outside every rate', (verdict) => {
    const { score } = runScorer(['B-1,GOOD,RIGHT', `B-2,OTHER,${verdict}`], 'c');
    const results = { YES: 0, NO: 1, NOT_AT_RISK: 0, UNDECIDABLE: 0, CONTRACT_NOT_CONFIRMED: 1 };
    expect(score).toMatchObject({ population: 2, identified: { office: 2 }, results, by_gao_outcome: { denied: results } });
    for (const group of ['A_new', 'v3_combined']) {
      expect(score.by_stratum_v3[group]).toMatchObject({ cases: 2, identified: { office: 2 }, results, decidable: 1, any_extension: { yes: 0, total: 1 }, by_gao_outcome: { denied: results } });
    }
  }, 30_000);

  it.each([
    ['has no audit row', ['B-1,GOOD,RIGHT']],
    ['was audited on a different contract', ['B-1,GOOD,RIGHT', 'B-2,GOOD,RIGHT']],
  ])('writes no score when a decided case %s', (_, audit) => {
    const { status, stderr, score } = runScorer(audit);
    expect(status).not.toBe(0);
    expect(stderr).toContain('B-2 (OTHER)');
    expect(score).toBeNull();
  }, 30_000);

  it('still writes the full case list when it refuses to score, so the unchecked contract can be read', () => {
    const { status, cases, score } = runScorer(['B-1,GOOD,RIGHT']);
    expect(status).not.toBe(0);
    expect(score).toBeNull();
    const lines = (cases ?? '').trim().split('\n');
    expect(lines).toHaveLength(3); // header + both cases
    expect(lines[1]).toMatch(/^"B-1",.*"GOOD".*"NO"/);
    expect(lines[2]).toMatch(/^"B-2",.*"OTHER".*"YES"/);
  }, 30_000);
});

describe('study 5 draft pages quote the confirmed-only figures the script prints', () => {
  const run = spawnSync('python3', ['contract_audit_score.py'], { cwd: STUDY, encoding: 'utf8' });
  const confirmed = (run.stdout ?? '').split('## confirmed only')[1] ?? '';
  /** "A total: any 38/52 73.1% (59.7-83.2%) | excl. option-only 28/42 66.7% (51.6-79.0%) | median 4.0 (...)" */
  const group = (name: string) => {
    const m = confirmed.match(new RegExp(`^${name}: any (\\d+)/(\\d+) ([\\d.]+)% \\(([\\d.]+)-([\\d.]+)%\\) \\| excl\\. option-only (\\d+)/(\\d+) ([\\d.]+)% \\(([\\d.]+)-([\\d.]+)%\\) \\| median ([\\d.]+) `, 'm'));
    if (!m) throw new Error(`no "${name}" line from contract_audit_score.py: ${run.stderr || run.error}`);
    const [k, n, pct, lo, hi, xk, xn, xpct, xlo, xhi, median] = m.slice(1);
    return { k, n, pct, lo, hi, xk, xn, xpct, xlo, xhi, median };
  };
  const page = (f: string) => readFileSync(join(REPO, 'docs/research', f), 'utf8');

  it('the page data file: rates for the incumbent group, none for the group too small to rate', () => {
    const line = (label: string, cases: number, g: ReturnType<typeof group>) => [label, cases, g.n, g.pct, g.lo, g.hi, g.xpct, g.xlo, g.xhi, g.median].join(',');
    expect(page('institute-page-2026-12-13/data/protest-delay.csv').trim().split(/\r?\n/).slice(1)).toEqual([
      line('Incumbent protested its loss', 320, group('A total')), `Another bidder protested,77,${group('B').n},,,,,,,`,
    ]);
  });

  it('the page chart draws only the group with a rate, and the text gives the other as counts', () => {
    const html = page('institute-page-2026-12-13/index.html'), a = group('A total'), b = group('B');
    const code = html.slice(html.indexOf("dash.draw('s3delay'"), html.indexOf('// Study 4: recompete facts.'));
    const data = parse(page('institute-page-2026-12-13/data/protest-delay.csv'), { columns: true });
    let chart: { rows: object[]; end: (r: object) => string } | undefined;
    const dash = { draw: (_: string, f: (el: object) => void) => f({}), data: () => ({ data }) };
    const MS = { guard: () => true, col: () => '', hbars: (_: object, o: typeof chart) => { chart = o; } };
    new Function('dash', 'MS', code)(dash, MS); // the page's own chart code
    expect(chart!.rows.map((r) => chart!.end(r))).toEqual([`${a.xpct}% (${a.xlo}–${a.xhi})`]);
    const card = html.slice(html.indexOf('id="s3-delay-chart"'), html.indexOf('id="s3-summary"'));
    expect(card).toContain(`${b.xk} of ${b.xn} kept working, too few to give a rate`);
    expect(card).not.toContain('data-field="median_months_added" data-row="1"');
  });

  it('the draft study: the table, the advice and the limits', () => {
    const a = group('A total'), b = group('B'), text = page('studies/gao-protests-what-to-know.md').replace(/\s+/g, ' ');
    expect(text).toContain(`| ${a.n} of 320 | ${a.pct}% (${a.k}/${a.n}; ${a.lo}-${a.hi}%) | ${a.xpct}% (${a.xk}/${a.xn}; ${a.xlo}-${a.xhi}%) | ${a.median} |`);
    expect(text).toContain(`| ${b.n} of 77 | ${b.k} of ${b.n} | ${b.xk} of ${b.xn} | too few to rate |`);
    expect(text).toContain(`(${a.xk} of ${a.xn}, ${a.xpct}%, leaving out routine option exercises; ${a.xlo}-${a.xhi}%). The median time added was **${Number(a.median)} months**`);
    expect(text).toContain(`${b.xk} of ${b.xn} confirmed cases`);
    expect(text).toContain(`has ${Number(a.n) + Number(b.n)} confirmed cases`);
    // The figures that rested on wrong contracts.
    expect(text).not.toMatch(/59\.7% leaving|67\.1%|7 of 9|77\.8%|12 of 25|about 6 in 10/);
  });
});
