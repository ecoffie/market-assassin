/**
 * Process benchmarks from main's history (docs/benchmarks/process-benchmarks.md). Pure functions over first-parent
 * merge commits and PR timestamps; scripts/ops/process-benchmarks.ts gathers the inputs (local git + GitHub REST).
 */

export interface FirstParentCommit { sha: string; date: string; subject: string; body: string }
export interface PrTimes { number: number; created_at: string; merged_at: string }

const DAY = 86_400_000;
const PR_MERGE = /^Merge pull request #(\d+) from (\S+)/;

const SQUASH = /\(#(\d+)\)\s*$/;

/** A first-parent commit is a PR landing when it is a GitHub merge commit or a squash merge ending "(#N)". */
export function prNumber(c: FirstParentCommit): number | null {
  const m = PR_MERGE.exec(c.subject) ?? SQUASH.exec(c.subject);
  return m ? Number(m[1]) : null;
}

/** The PR title: a merge commit's first body line, or a squash commit's subject. */
export function prTitle(c: FirstParentCommit): string {
  if (!PR_MERGE.test(c.subject)) return c.subject;
  return c.body.split('\n').map((l) => l.trim()).find(Boolean) ?? '';
}

/** Strict: the first-parent subject starts with "Revert". */
export function isStrictRevert(c: FirstParentCommit): boolean {
  return /^revert\b/i.test(c.subject);
}

/** Broad: also a PR merge of a revert branch, or whose PR title starts with "Revert". */
export function isRevert(c: FirstParentCommit): boolean {
  if (isStrictRevert(c)) return true;
  const m = PR_MERGE.exec(c.subject);
  if (!m) return false;
  return /\/(revert-\d+|revert\/)/i.test(m[2]!) || /^revert\b/i.test(prTitle(c));
}

export interface WindowStats { days: number; merged_prs: number; per_day: number; reverts_strict: number; reverts: number; revert_rate: number | null }

export function windowStats(commits: FirstParentCommit[], nowMs: number, days: number): WindowStats {
  const inW = commits.filter((c) => { const t = Date.parse(c.date); return t > nowMs - days * DAY && t <= nowMs; });
  const merged = inW.filter((c) => prNumber(c) !== null).length;
  const reverts = inW.filter(isRevert).length;
  return { days, merged_prs: merged, per_day: Math.round((merged / days) * 10) / 10, reverts_strict: inW.filter(isStrictRevert).length, reverts, revert_rate: merged ? reverts / merged : null };
}

/** Merged PRs per ISO week (Monday start, UTC), newest first. */
export function weekly(commits: FirstParentCommit[], nowMs: number, weeks: number): Array<{ week_of: string; merged_prs: number; reverts: number }> {
  const now = new Date(nowMs);
  const monday = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - ((now.getUTCDay() + 6) % 7) * DAY;
  const out: Array<{ week_of: string; merged_prs: number; reverts: number }> = [];
  for (let w = 0; w < weeks; w++) {
    const start = monday - w * 7 * DAY;
    const inW = commits.filter((c) => { const t = Date.parse(c.date); return t >= start && t < start + 7 * DAY; });
    out.push({ week_of: new Date(start).toISOString().slice(0, 10), merged_prs: inW.filter((c) => prNumber(c) !== null).length, reverts: inW.filter(isRevert).length });
  }
  return out;
}

/**
 * Fix-forward within 7 days: a BEST-EFFORT HEURISTIC. A merged PR counts as a fix-forward of an earlier PR when its
 * title says fix / hotfix / follow-up / regression / restore AND it names "#N" for a PR merged in the 7 days before it.
 * It misses fixes that do not name the PR and can count a fix that names an unrelated PR.
 */
export function fixForwards(commits: FirstParentCommit[], nowMs: number, days: number): Array<{ fix_pr: number; fixes_pr: number; hours_after: number }> {
  const merged = new Map<number, number>();
  for (const c of commits) { const n = prNumber(c); if (n !== null) merged.set(n, Date.parse(c.date)); }
  const out: Array<{ fix_pr: number; fixes_pr: number; hours_after: number }> = [];
  for (const c of commits) {
    const n = prNumber(c);
    const t = Date.parse(c.date);
    if (n === null || t <= nowMs - days * DAY || t > nowMs || isRevert(c)) continue;
    const title = prTitle(c);
    if (!/\b(fix(es|ed)?|hotfix|follow-?up|regression|restore[sd]?)\b/i.test(title)) continue;
    for (const ref of title.matchAll(/#(\d{2,6})\b/g)) {
      const target = Number(ref[1]);
      const tm = merged.get(target);
      if (target !== n && tm !== undefined && tm < t && t - tm <= 7 * DAY) { out.push({ fix_pr: n, fixes_pr: target, hours_after: Math.round((t - tm) / 3_600_000) }); break; }
    }
  }
  return out;
}

export function quantile(xs: number[], q: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const i = Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1));
  return s[i]!;
}

/** PR open→merged hours over PRs merged in the window: median, p90, count. */
export function leadTime(prs: PrTimes[], nowMs: number, days: number): { n: number; median_h: number | null; p90_h: number | null } {
  const hours = prs.filter((p) => { const t = Date.parse(p.merged_at); return t > nowMs - days * DAY && t <= nowMs; })
    .map((p) => (Date.parse(p.merged_at) - Date.parse(p.created_at)) / 3_600_000);
  const r = (x: number | null) => (x === null ? null : Math.round(x * 10) / 10);
  return { n: hours.length, median_h: r(quantile(hours, 0.5)), p90_h: r(quantile(hours, 0.9)) };
}
