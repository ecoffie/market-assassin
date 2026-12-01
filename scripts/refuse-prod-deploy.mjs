#!/usr/bin/env node
/**
 * Preview-only deploy. Production ships when a PR merges to main and Vercel
 * Git builds that commit. Agents have no chat-approval exception.
 *
 *   npm run deploy
 *   npm run deploy:preview
 *   npm run deploy -- --prod                  → refused
 *   npm run deploy -- --target production     → refused
 *   npm run deploy -- --target=production     → refused
 *   npm run deploy -- promote|rollback|redeploy|alias → refused
 */
import { spawnSync } from 'node:child_process';

const REFUSAL =
  'REFUSED: production deploys only from main through Vercel Git. No vercel --prod, --target production, promote, rollback, redeploy, alias, or --skip-domain. Use `npm run deploy:preview` for a preview.';

// Vercel CLI subcommands that move or replace what a production domain serves.
const PROD_SUBCOMMANDS = new Set(['promote', 'rollback', 'redeploy', 'alias']);

// Split each argv element on whitespace too, so `"--target production"` passed as one
// quoted argument is judged the same as two arguments.
function tokens(argv) {
  return argv.flatMap((a) => String(a).trim().split(/\s+/)).filter(Boolean);
}

export function prodDeployRefusal(argv) {
  const t = tokens(argv);
  for (let i = 0; i < t.length; i++) {
    const tok = t[i].toLowerCase();
    // --prod, --prod=true, --production, --production=1
    if (/^--prod(uction)?(=.*)?$/.test(tok)) return REFUSAL;
    if (/^--skip-domain(=.*)?$/.test(tok)) return REFUSAL;
    // --target=production, and --target production (value in the next token).
    // A --target with no value is refused: the guard cannot tell where it would go.
    if (tok === '--target' || tok.startsWith('--target=')) {
      const value = tok === '--target' ? (t[i + 1] ?? '').toLowerCase() : tok.slice('--target='.length);
      if (value === '' || value === 'production' || value.startsWith('-')) return REFUSAL;
    }
    if (PROD_SUBCOMMANDS.has(tok)) return REFUSAL;
  }
  return null;
}

const isCli = process.argv[1] && process.argv[1].endsWith('refuse-prod-deploy.mjs');
if (isCli) {
  const args = process.argv.slice(2);
  const refusal = prodDeployRefusal(args);
  if (refusal) {
    console.error(refusal);
    process.exit(1);
  }
  const result = spawnSync('vercel', ['deploy', ...args], { stdio: 'inherit' });
  process.exit(result.status ?? 1);
}
