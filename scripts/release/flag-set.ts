/**
 * Set ONE Vercel environment variable, refusably and on the record. Logic: src/lib/release/flag-set.ts.
 *
 *   npx tsx scripts/release/flag-set.ts NAME VALUE --env production --approval "<Eric's words + Agent 4 verdict ref>"
 *        [--replace] [--allow-star] [--operator <role, e.g. claude-local>]
 *   <secret source> | npx tsx scripts/release/flag-set.ts NAME --secret --env production --approval "<…>" [--replace]
 *        (key rotation: value on stdin only, never echoed; a value on argv is refused)
 *
 * Runs `vercel env ls / rm / add` in the CURRENT directory (its .vercel/project.json must name market-assassin). The value
 * goes to `vercel env add` on stdin, never on the command line. Appends a public-safe line to docs/ops/flag-ledger.md.
 * NEVER redeploys: production picks the change up on its next build, which needs Eric's explicit OK.
 *
 * PRODUCTION TYPE-BACK (an accident guard, NOT an access control): with --env production the script opens /dev/tty (not
 * stdin, so --secret's pipe still works) and the variable name must be typed back; with no terminal it refuses. Any
 * process can get a pseudo-terminal and pass this, so it only catches a mistyped --env. CLAUDE.md's never-list (agents
 * never change production env vars) is enforced by keeping production-capable Vercel credentials out of agent
 * environments.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, openSync, readFileSync, readSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { LEDGER_HEADER, parseBuildStamp, parseEnvListing, setFlag, type Confirmation, type Env } from '../../src/lib/release/flag-set';

const argv = process.argv.slice(2);
const val = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
const TAKES_VALUE = new Set(['--env', '--approval', '--operator']);
const positional = argv.filter((a, i) => !a.startsWith('--') && !TAKES_VALUE.has(argv[i - 1]));
const SECRET = argv.includes('--secret');
const [name, argvValue] = positional;
const LEDGER = join(process.cwd(), 'docs', 'ops', 'flag-ledger.md');
const vercel = (args: string[], input?: string) => execFileSync('vercel', args, { encoding: 'utf8', input, stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'] });

/** Ask the human at the controlling terminal to type the variable name back. No terminal = 'no-tty'. */
function confirmAtTty(name: string, env: Env): Confirmation {
  let fd: number;
  try { fd = openSync('/dev/tty', 'r+'); } catch { return 'no-tty'; }
  try {
    writeSync(fd, `You are changing ${name} in ${env.toUpperCase()}. Type the variable name to confirm: `);
    const buf = Buffer.alloc(256);
    let typed = '';
    while (!typed.includes('\n') && typed.length < 256) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      typed += buf.toString('utf8', 0, n);
    }
    return typed.split('\n')[0].trim() === name ? 'confirmed' : 'mismatch';
  } catch { return 'no-tty'; } finally { closeSync(fd); }
}

/** CLI usage errors (an unknown subcommand or flag), as opposed to a real failure of a known command. */
const UNSUPPORTED = /unknown (command|option|argument|subcommand)|not a valid (command|subcommand)|invalid (command|subcommand)|did you mean/i;
const errText = (e: unknown) => {
  const x = e as { stderr?: string | Buffer; stdout?: string | Buffer; message?: string };
  return `${x.stderr ?? ''}\n${x.stdout ?? ''}\n${x.message ?? ''}`;
};

/** --secret: the whole of stdin is the value (one trailing newline trimmed). Never printed. */
function readStdinSecret(): string {
  if (process.stdin.isTTY) throw new Error('--secret reads the value from stdin; pipe it in (e.g. from your secret manager), never type it on the command line');
  return readFileSync(0, 'utf8').replace(/\r?\n$/, '');
}

async function main() {
  if (SECRET && argvValue != null) throw new Error('--secret refuses a value on the command line (it would land in shell history and process lists); pipe it on stdin instead');
  const value = SECRET ? readStdinSecret() : argvValue;
  if (!name || value == null) throw new Error('usage: flag-set.ts NAME VALUE --env production --approval "<…>" [--replace] [--allow-star] [--operator <role>]\n       flag-set.ts NAME --secret --env production --approval "<…>" [--replace]   (value on stdin)');
  const res = await setFlag({
    name, value, env: (val('env') ?? '') as Env, approval: val('approval') ?? '',
    replace: argv.includes('--replace'), allowStar: argv.includes('--allow-star'), secret: SECRET,
  }, {
    projectJson: () => { const p = join(process.cwd(), '.vercel', 'project.json'); return existsSync(p) ? readFileSync(p, 'utf8') : null; },
    listNames: (env) => {
      try { return parseEnvListing(vercel(['env', 'ls', env, '--format', 'json'])); } catch (e) {
        if (!UNSUPPORTED.test(errText(e))) throw e;
        return parseEnvListing(vercel(['env', 'ls', env]));
      }
    },
    confirmProduction: async (n, env) => confirmAtTty(n, env),
    update: (n, env, v) => {
      try { vercel(['env', 'update', n, env, '--yes'], v); return 'updated'; } catch (e) {
        if (UNSUPPORTED.test(errText(e))) return 'unsupported';
        throw e;
      }
    },
    remove: (n, env) => { vercel(['env', 'rm', n, env, '--yes']); },
    add: (n, env, v) => { vercel(['env', 'add', n, env], v); },
    servingSha: async () => {
      try { const r = await fetch('https://getmindy.ai/opportunity-map', { headers: { 'User-Agent': 'mindy-flag-set' } }); return r.ok ? parseBuildStamp(await r.text()) : null; } catch { return null; }
    },
    appendLedger: (line) => { if (!existsSync(LEDGER)) writeFileSync(LEDGER, LEDGER_HEADER); appendFileSync(LEDGER, `${line}\n`); },
    operator: () => (val('operator') || process.env.FLAG_OPERATOR || 'unrecorded').replace(/[|\n]/g, ' ').slice(0, 40),
    now: () => new Date(),
  });
  for (const l of res.lines) console.log(l);
  process.exit(res.ok ? 0 : 1);
}

main().catch((e) => { console.error('flag-set FAILED:', e instanceof Error ? e.message : e); process.exit(1); });
