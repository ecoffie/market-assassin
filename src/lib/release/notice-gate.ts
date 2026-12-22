/**
 * Principle 11 (notice-verify on a notice path), merge-gate check. `.cursor/skills/notice-verify/SKILL.md` and
 * docs/benchmarks/notice-verify/README.md.
 *
 * When the PR diff touches a notice path (the paths in `scripts/ma-skill-registry.json` `noticeVerify`, which is the path
 * authority, or anything named notice-verify), the ONE canonical checker runs at the PR head: `fixtureProblems()` from
 * src/lib/chat/eval/notice-verify.ts, never a copy. A frozen fixture whose `must_quote` is not in its `notice_text` (after
 * the checker's own normalization), an unreadable fixture, or a missing field fails. Touching the checker, prompt,
 * runner or tests re-runs it over every frozen fixture at the head, so a change to the matching rules cannot leave a
 * fixture quietly invalid.
 *
 * Quotes here are the frozen fixtures' `must_quote`. A notice quote in a PR body or a draft is not read by this gate.
 */
import { fixtureProblems, type FixtureFile } from '../chat/eval/notice-verify';

export interface NoticeRegistry { noticeVerify?: Record<string, string[]> }

/** Every path the registry lists for notice-verify (files and the fixture directory). */
export function noticePathsFromRegistry(registry: NoticeRegistry): string[] {
  return Object.values(registry.noticeVerify ?? {}).flat().filter((p): p is string => typeof p === 'string' && p.length > 0);
}

const underPath = (file: string, path: string): boolean => file === path || file.startsWith(path.endsWith('/') ? path : `${path}/`);
export const isNoticePath = (file: string, registryPaths: string[]): boolean => registryPaths.some((p) => underPath(file, p)) || /(^|\/)notice-verify/i.test(file);

export interface NoticeDeps {
  readFile(path: string): Promise<string | null>;
  /** File names directly inside a directory at the head; null when the directory does not exist. */
  listDir(path: string): Promise<string[] | null>;
}

export interface NoticeInput {
  files: Array<{ filename: string; status?: string }>;
  registryPaths: string[];
  fixtureDir: string;
}

async function fixtureCheck(path: string, deps: NoticeDeps): Promise<string[]> {
  const text = await deps.readFile(path);
  if (text === null) return [`${path} cannot be read at the head`];
  let parsed: Partial<FixtureFile>;
  try { parsed = JSON.parse(text) as Partial<FixtureFile>; } catch { return [`${path} is not valid JSON`]; } // trap-ok: returned as a problem, which fails the gate
  return fixtureProblems(parsed).map((p) => `${path}: ${p}`);
}

export async function noticeProblems(input: NoticeInput, deps: NoticeDeps): Promise<string[]> {
  const dir = input.fixtureDir.replace(/\/$/, '');
  const noticeFiles = input.files.filter((f) => isNoticePath(f.filename, input.registryPaths));
  if (!noticeFiles.length) return [];
  const touched = noticeFiles.filter((f) => f.status !== 'removed');
  const touchedFixtures = touched.filter((f) => f.filename.startsWith(`${dir}/`) && f.filename.endsWith('.json')).map((f) => f.filename);
  // A removed notice file (a deleted fixture or checker) still re-runs the remaining fixtures: deletion is a change to what is checked.
  const touchedOther = noticeFiles.some((f) => f.status === 'removed' || !(f.filename.startsWith(`${dir}/`) && f.filename.endsWith('.json')));
  const toRun = new Set(touchedFixtures);
  if (touchedOther) {
    const listed = await deps.listDir(dir);
    if (listed === null) return [`Notice: ${dir} does not exist at the head, so the frozen notice fixtures cannot be checked`];
    for (const name of listed) if (name.endsWith('.json')) toRun.add(`${dir}/${name}`);
  }
  if (!toRun.size) return [`Notice: the diff touches a notice path but no frozen fixture was found in ${dir} to run the checker on`];
  const problems: string[] = [];
  for (const path of [...toRun].sort()) for (const p of await fixtureCheck(path, deps)) problems.push(`Notice: ${p}`);
  return problems;
}
