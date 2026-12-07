/** Shared paths and argument helpers for the incumbent retention test scripts. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = dirname(fileURLToPath(import.meta.url));
/** Everything generated is local and git-ignored: rebuilt from the public USAspending API. */
export function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** `--out-dir <path>` (relative paths resolve against this folder); default out/ so existing T4 files are never touched. */
const outArg = arg('out-dir');
export const OUT_DIR = outArg ? (isAbsolute(outArg) ? outArg : resolve(ROOT, outArg)) : join(ROOT, 'out');
/** `--labels <path>` (relative to this folder); default labels.json. */
const labelsArg = arg('labels');
export const LABELS_PATH = labelsArg ? (isAbsolute(labelsArg) ? labelsArg : resolve(ROOT, labelsArg)) : join(ROOT, 'labels.json');

export const flag = (name: string) => process.argv.includes(`--${name}`);

export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
}
