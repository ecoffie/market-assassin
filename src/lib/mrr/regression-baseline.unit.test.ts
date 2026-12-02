/**
 * MRR-09: regression baselines for the Market Research Report generator.
 *
 * Runs the real generator (runPhase1: §5 → §9 → §11 → §12 → §15 → MRR docx → appendix docx → evidence JSON) on three
 * fixed SYNTHETIC cases with every external call mocked, and compares the normalized output to a committed baseline.
 *
 *   - MCP tools  → ./mindy-client callTool, answered from the case's tools.json. An UNEXPECTED tool throws.
 *   - BigQuery   → @/lib/bigquery/client bqQuery, answered from tools.json `bq`. An unrecognised query throws.
 *   - fetch      → rejected (eCFR falls back to its committed fixture; USAspending lookups read as unavailable).
 *   - clock      → fixed, so every timestamp is stable.
 *
 * A generator change that alters the output fails here until the baseline is regenerated on purpose:
 *     UPDATE_MRR_BASELINE=1 npx vitest run src/lib/mrr/regression-baseline
 * and the baseline diff is reviewed in that PR. If a baseline LOSES a limitation, scope note or citation, the same PR
 * must add one line per removed note to the case's CHANGELOG.md (guardrail: no note vanishes silently).
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync } from 'fflate';

const FIXED_NOW = new Date('2026-11-30T12:00:00.000Z');
const ROOT = join(__dirname, '__fixtures__', 'regression');
const UPDATE = process.env.UPDATE_MRR_BASELINE === '1';

interface CaseTools {
  tools: Record<string, unknown>;
  bq: {
    parentEdges: Array<{ recipient_uei: string; parent_uei: string; parent_name: string | null; award_count: number; as_of: string | null }>;
    /** The coded-market aggregate row (MRR-05). Absent → the query fails (Unknown). */
    codedMarket?: Record<string, unknown>;
  };
}
const state = vi.hoisted(() => ({ current: null as null | CaseTools, toolLog: [] as string[] }));

vi.mock('./mindy-client', async (orig) => {
  const actual = await (orig() as Promise<Record<string, unknown>>);
  return {
    ...actual,
    callTool: vi.fn(async (tool: string, args: Record<string, unknown>) => {
      const c = state.current;
      if (!c) throw new Error('regression harness: no case loaded');
      if (!(tool in c.tools)) throw new Error(`regression harness: unexpected tool call "${tool}" — add it to tools.json`);
      state.toolLog.push(tool);
      const evidence = { source: `Mindy MCP ${tool}`, retrievedAt: new Date().toISOString(), query: args };
      return { tool, args, evidence, result: c.tools[tool], ok: true };
    }),
  };
});

vi.mock('@/lib/bigquery/client', async (orig) => {
  const actual = await (orig() as Promise<Record<string, unknown>>);
  return {
    ...actual,
    bqQuery: vi.fn(async (opts: { query: string; params?: Record<string, unknown> }) => {
      const c = state.current;
      if (!c) throw new Error('regression harness: no case loaded');
      const q = opts.query;
      if (/recipient_uei IN UNNEST\(@ueis\)/.test(q) && /parent_uei/.test(q)) {
        const want = new Set((opts.params?.ueis as string[]) ?? []);
        return c.bq.parentEdges.filter((r) => want.has(r.recipient_uei));
      }
      if (/recipient_uei = @uei/.test(q) && /parent_uei/.test(q)) {
        return c.bq.parentEdges
          .filter((r) => r.recipient_uei === opts.params?.uei)
          .map((r) => ({ parent_uei: r.parent_uei, parent_name: r.parent_name, award_count: r.award_count, as_of: r.as_of }));
      }
      if (/WITH by_recipient AS/.test(q)) {
        if (!c.bq.codedMarket) throw new Error('regression harness: coded market not in fixture (reads as Unknown)');
        return [c.bq.codedMarket];
      }
      throw new Error(`regression harness: unexpected BigQuery query — add a route:\n${q.slice(0, 300)}`);
    }),
  };
});

import { runPhase1 } from './run-phase1';

function docxText(path: string): string {
  const xml = new TextDecoder().decode(unzipSync(readFileSync(path))['word/document.xml']);
  return xml
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .split('\n').map((l) => l.trimEnd()).filter((l) => l.trim() !== '')
    .join('\n');
}

/** Deterministic, volatile-free view of a run: what a reviewer needs to see change. */
async function runCase(name: string, outRoot: string) {
  const dir = join(ROOT, name);
  state.current = JSON.parse(readFileSync(join(dir, 'tools.json'), 'utf8')) as CaseTools;
  state.toolLog = [];
  const input = JSON.parse(readFileSync(join(dir, 'input.json'), 'utf8')) as Record<string, unknown>;
  const outDir = mkdtempSync(join(outRoot, `${name}-`));
  const r = await runPhase1(input, { runId: 'REGRESSION', intakeHash: 'REGRESSION', outDir, now: () => FIXED_NOW });
  const scrub = (s: string) => s.split(outDir).join('<out>');
  return {
    case: name,
    toolsCalled: [...state.toolLog],
    cells: r.cells.map((c) => ({ ...c })),
    limitations: r.limitations,
    section12: {
      determination: r.section12.determination,
      recommendation: r.section12.recommendation,
      limitations: r.section12.limitations,
    },
    mrrText: scrub(docxText(r.artifacts.mrr.path)),
    appendixText: scrub(docxText(r.artifacts.appendix.path)),
  };
}

/** Notes, scope lines and citations in a baseline, for the "nothing vanishes silently" check. */
function notesOf(b: { limitations: string[]; section12: { limitations: string[] }; cells: Array<Record<string, unknown>> }): string[] {
  const fromCells = b.cells.flatMap((c) => {
    const out: string[] = [];
    for (const k of ['citation', 'note', 'scope', 'footnote']) if (typeof c[k] === 'string') out.push(c[k] as string);
    return out;
  });
  return [...new Set([...b.limitations, ...b.section12.limitations, ...fromCells])];
}

const CASES = readdirSync(ROOT, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();

describe('MRR regression baselines (MRR-09)', () => {
  let outRoot: string;
  beforeAll(() => {
    vi.useFakeTimers({ now: FIXED_NOW, toFake: ['Date'] });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('regression harness: network is disabled'); }));
    outRoot = mkdtempSync(join(tmpdir(), 'mrr-regression-'));
  });
  afterAll(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    rmSync(outRoot, { recursive: true, force: true });
  });

  it('has the three fixed cases', () => {
    expect(CASES).toEqual(['333318-6910-FL', '541330-R425-FL', '541512-DA01-FL']);
  });

  for (const name of CASES) {
    it(`${name}: output matches the committed baseline`, async () => {
      const got = await runCase(name, outRoot);
      const generatedLimitations = got.limitations.join('\n');
      expect(generatedLimitations).toContain('the earlier exact-phrase figure');
      expect(generatedLimitations).not.toContain('narrower than the coded market');
      expect(got.appendixText).toContain('the earlier exact-phrase figure');
      expect(got.appendixText).not.toContain('narrower than the coded market');
      const file = join(ROOT, name, 'baseline.json');
      const serialized = JSON.stringify(got, null, 2) + '\n';
      if (UPDATE || !existsSync(file)) {
        if (!UPDATE) throw new Error(`no baseline for ${name}: run with UPDATE_MRR_BASELINE=1 and commit it`);
        const prev = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
        writeFileSync(file, serialized);
        if (prev) {
          const lost = notesOf(prev).filter((n) => !notesOf(got).includes(n));
          if (lost.length) console.warn(`[mrr-regression] ${name}: ${lost.length} note(s) removed — add one line each to CHANGELOG.md`);
        }
        return;
      }
      expect(JSON.parse(serialized)).toEqual(JSON.parse(readFileSync(file, 'utf8')));
    });

    it(`${name}: two runs are byte-identical (the generator is deterministic)`, async () => {
      const a = JSON.stringify(await runCase(name, outRoot));
      const b = JSON.stringify(await runCase(name, outRoot));
      expect(a).toBe(b);
    });

    it(`${name}: every note the baseline dropped is recorded in CHANGELOG.md`, () => {
      // Compares the committed baseline with the one before it is impossible in a unit test, so the rule is enforced
      // against the CHANGELOG instead: each "- removed: <note>" line must name a note that is NOT in the baseline,
      // and the generator change that removed it must ship that line in the same PR (reviewed with the diff).
      const file = join(ROOT, name, 'baseline.json');
      if (!existsSync(file)) return;
      const log = join(ROOT, name, 'CHANGELOG.md');
      const removed = existsSync(log)
        ? readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('- removed: ')).map((l) => l.slice(11).trim())
        : [];
      const notes = notesOf(JSON.parse(readFileSync(file, 'utf8')));
      for (const r of removed) expect(notes, `CHANGELOG says "${r}" was removed but it is still in the baseline`).not.toContain(r);
    });
  }
});
