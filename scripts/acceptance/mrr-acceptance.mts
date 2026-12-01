/**
 * ACCEPTANCE: Market Research Report (MRR). Runs the real generator (runPhase1, the same path as `scripts/mrr-run.mts`)
 * for each requirement, then grades the RENDERED cells with the deterministic checks in src/lib/mrr/acceptance-checks.ts,
 * one per defect class fixed in #2672 (§9 amount labels and order numbers, §12 empty-pool Rule of Two, §5 retired NAICS,
 * §11 developer text and certification wording, no data-freshness dates). Exits 1 on any failure; writes a JSON +
 * Markdown report plus each run's Word files.
 *
 * Requirements are FILES passed as arguments (a requirement JSON per run, same shape as `mrr-run.mts --requirement`),
 * kept OUTSIDE this public repo: which requirements a customer is pursuing is customer information.
 *
 *   npx tsx scripts/acceptance/mrr-acceptance.mts --requirement ~/mrr/req1.json --requirement ~/mrr/req2.json ... [--out acceptance-out/mrr]
 *   npx tsx scripts/acceptance/mrr-acceptance.mts --requirements-dir ~/mrr/acc-orlando
 *
 * Ready to schedule: no prompts, args/env only, non-zero exit on any failure.
 */
import { config } from 'dotenv';
config({ path: '.env.local' });
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import { argValue, argValues, createReport, defaultOut } from './lib/acceptance-report.mjs';

const { runPhase1 } = await import('../../src/lib/mrr/run-phase1');
const { checkMrrCells } = await import('../../src/lib/mrr/acceptance-checks');

const files = [...argValues('--requirement')];
const dir = argValue('--requirements-dir') || process.env.MRR_ACCEPTANCE_DIR;
if (dir) for (const f of readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) files.push(join(dir, f));
if (!files.length) { console.error('Pass --requirement <file.json> (repeatable) or --requirements-dir <dir> (or MRR_ACCEPTANCE_DIR).'); process.exit(2); }
const out = argValue('--out') || defaultOut('mrr');

// Same env hygiene as scripts/mrr-run.mts (a pasted key with a literal \n breaks the client).
for (const key of ['SUPABASE_SERVICE_ROLE_KEY', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'NEXT_PUBLIC_SUPABASE_URL']) {
  const v = process.env[key];
  if (typeof v === 'string' && (v.includes('\\n') || /[\r\n]/.test(v))) process.env[key] = v.replace(/\\n/g, '').replace(/[\r\n]/g, '').trim();
}

const report = createReport('Market Research Report: acceptance');

for (const file of files) {
  const name = basename(file, '.json');
  let input: Record<string, unknown>;
  try {
    input = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    report.check(name, 'requirement file reads as JSON', false, String(e));
    continue;
  }
  const runId = randomBytes(8).toString('base64url');
  const intakeHash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  let result: Awaited<ReturnType<typeof runPhase1>>;
  try {
    result = await runPhase1(input as never, { runId, intakeHash, outDir: `${out}-runs/${name}` });
  } catch (e) {
    report.check(name, 'generator run completed', false, e instanceof Error ? e.message : String(e));
    continue;
  }
  report.check(name, 'generator run completed', true);
  report.check(name, 'Word report written', existsSync(result.artifacts.mrr.path), result.artifacts.mrr.path);
  for (const c of checkMrrCells(result.cells)) report.check(name, `${c.section}: ${c.label}`, c.ok, c.detail);

  const by = (s: string) => result.cells.filter((c) => c.state === s).length;
  report.section(name, 'Run', [
    `- Requirement: ${result.requirement.normalized.title} (NAICS ${result.requirement.normalized.naics ?? 'n/a'}, PSC ${result.requirement.normalized.psc ?? 'n/a'})`,
    `- Cells: ${result.cells.length} (value ${by('value')}, recorded zero ${by('true_zero')}, unknown ${by('unknown')}, degraded ${by('degraded')})`,
    `- Word report: ${result.artifacts.mrr.path}`,
  ].join('\n'));
  const show = (re: RegExp) => result.cells.filter((c) => re.test(c.label)).map((c) => `- ${c.label}: ${c.text.replace(/\n/g, ' ').slice(0, 240)}`).join('\n') || '- (none)';
  report.section(name, '§5 taxonomy', show(/^§5 (Primary NAICS|NAICS description|SBA size standard)$/));
  report.section(name, '§9 awards (numbers and amounts)', show(/^§9 Award \d+ (contract number|amount|other amounts)$/));
  report.section(name, '§12 Rule of Two', show(/^§12 (Rule of Two determination|Capable small-business parent companies counted)$/));
}

process.exit(report.finish(out));
