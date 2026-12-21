/**
 * W7-1: may a registered check go active, stay in shadow, or is it rejected? (src/lib/evals/checks/registry.ts)
 *
 *   npx tsx --tsconfig tsconfig.json scripts/eval/validate-check.mts --check <id> --dev <labels.json> --blind <labels.json>
 *
 * Each label file is { dataset: { status, status_reason, labelled_by, rubric_version }, examples: LabelledExample[] }
 * (dataset-status.ts). Prints split counts and precision/recall only — never per-case results, so a blind split stays
 * blind. Exit 0 = may be active, 3 = shadow only, 1 = rejected, 2 = usage error.
 * A judge check calls its judge on every example: run it where that cost is accepted.
 */
import { readFileSync } from 'node:fs';
import { readDatasetMeta } from '../../src/lib/evals/dataset-status';
import { CHECKS, validateCheck, type LabelledExample } from '../../src/lib/evals/checks/registry';

const argv = process.argv.slice(2);
const arg = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const usage = (msg: string): never => { console.error(msg); process.exit(2); };

const id = arg('check') ?? usage('--check <id> is required');
const check = CHECKS.find((c) => c.id === id) ?? usage(`no registered check "${id}" (registered: ${CHECKS.map((c) => c.id).join(', ') || 'none'})`);
const load = (flag: 'dev' | 'blind') => {
  const file = arg(flag) ?? usage(`--${flag} <labels.json> is required`);
  const json = JSON.parse(readFileSync(file, 'utf8')) as { examples?: LabelledExample[] };
  if (!Array.isArray(json.examples)) usage(`${file}: no "examples" array`);
  return { meta: readDatasetMeta(json, file), examples: json.examples! };
};
const dev = load('dev');
const blind = load('blind');

const v = await validateCheck(check, { dev: dev.examples, blind: blind.examples }, { dev: dev.meta, blind: blind.meta });
const line = (name: string, m: typeof v.dev) => `${name}: ${m.fails} fails, ${m.passes} passes; precision ${m.precision ?? 'undefined'}, recall ${m.recall ?? 'undefined'}`;
console.log(`${v.check}@v${v.version}: ${v.decision.toUpperCase()}${v.shadow_min_days ? ` (shadow ≥${v.shadow_min_days} days)` : ''}`);
console.log(line('dev  ', v.dev));
console.log(line('blind', v.blind));
for (const r of v.reasons) console.log(`  - ${r}`);
process.exit(v.decision === 'active' ? 0 : v.decision === 'shadow' ? 3 : 1);
