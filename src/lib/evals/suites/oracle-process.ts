/**
 * Runs an existing oracle script as a child process for a `db` eval suite. The oracle scripts own their live-data
 * logic (and their .env.local loading); the suite only maps their machine-readable output onto cases. Tests inject a
 * fake runner so no process is spawned.
 */
import { spawn } from 'node:child_process';

export interface ProcessResult { code: number | null; stdout: string; stderr: string }
export type ProcessRunner = (cmd: string, args: string[], opts?: { timeoutMs?: number }) => Promise<ProcessResult>;

export const runProcess: ProcessRunner = (cmd, args, opts = {}) => new Promise((resolve) => {
  const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
  let stdout = '', stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  const timer = opts.timeoutMs ? setTimeout(() => { stderr += `\n[timed out after ${opts.timeoutMs} ms]`; child.kill('SIGTERM'); }, opts.timeoutMs) : null;
  child.on('error', (e) => { if (timer) clearTimeout(timer); resolve({ code: null, stdout, stderr: stderr + String(e) }); });
  child.on('close', (code) => { if (timer) clearTimeout(timer); resolve({ code, stdout, stderr }); });
});

/** The first error line of a child's output (else its last lines), for an ungraded case's error. */
export function tail(s: string, n = 3): string {
  const lines = s.trim().split('\n').map((l) => l.trim()).filter(Boolean);
  const err = lines.find((l) => /^(\w*Error\b|✗)/.test(l));
  return (err ?? lines.slice(-n).join(' / ')).slice(0, 400);
}
