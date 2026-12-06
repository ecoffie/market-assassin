/** Shared paths and file IO for the extraction eval scripts. */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { GoldFile, PackageSnapshot } from '../../src/lib/evals/extraction/gold';

export const ROOT = dirname(fileURLToPath(import.meta.url));
export const GOLD_DIR = join(ROOT, 'gold');
/** Package snapshots are local (git-ignored): public SAM text, but large. Gold pins their sha256. */
export const SNAP_DIR = join(ROOT, 'out', 'snapshots');
export const RUNS_DIR = join(ROOT, 'out', 'runs');

export function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
}

export const snapshotPath = (noticeId: string) => join(SNAP_DIR, `${noticeId}.json`);
export const goldPath = (noticeId: string) => join(GOLD_DIR, `${noticeId}.json`);

export function loadSnapshot(noticeId: string): PackageSnapshot | null {
  const p = snapshotPath(noticeId);
  return existsSync(p) ? readJson<PackageSnapshot>(p) : null;
}

export function listGold(): GoldFile[] {
  if (!existsSync(GOLD_DIR)) return [];
  return readdirSync(GOLD_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => readJson<GoldFile>(join(GOLD_DIR, f)));
}

export function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

export const flag = (name: string) => process.argv.includes(`--${name}`);
