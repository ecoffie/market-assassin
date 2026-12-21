/**
 * The shared gh() helper (scripts/release/lib/production.ts) must carry gh api responses larger
 * than execFileSync's 1 MiB default maxBuffer. The weekly open-PR triage workflow has failed on
 * every scheduled run with `spawnSync gh ENOBUFS` (runs 49525310777, 47977558987): the recursive
 * main tree is ~3.8 MB (2026-12-15: 3,778,743 bytes / 14,300 entries), and a large PR's files
 * list (with patch text) crosses the default too, so no triage report was ever published.
 *
 * The fake gh below emits a payload bigger than today's real tree and the test points PATH at
 * it, so gh() runs it instead of the real CLI (the same resolution execFileSync does). No
 * network is needed: on main the helper kills the child at 1 MiB and rethrows ENOBUFS before
 * its REST fallback ever runs.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gh } from '../../scripts/release/lib/production';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe('gh() (scripts/release/lib/production): execFileSync maxBuffer', () => {
  it("returns a gh api response larger than execFileSync's 1 MiB default (the real main tree is ~3.8 MB)", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'gh-max-buffer-'));
    dirs.push(dir);
    // Bigger than today's real recursive tree (3,778,743 bytes) so the pin cannot rot below the
    // live payload, and comfortably under the fix's 16 MiB (the same buffer train.ts gives its
    // own gh api reads).
    const bytes = 5 * 1024 * 1024;
    expect(bytes, 'fixture must exceed the 1 MiB execFileSync default it exists to beat').toBeGreaterThan(1024 * 1024);
    const payload = path.join(dir, 'payload.json');
    writeFileSync(payload, JSON.stringify({ data: 'a'.repeat(bytes) }));
    const bin = path.join(dir, 'gh');
    writeFileSync(bin, `#!/bin/sh\ncat "${payload}"\n`);
    chmodSync(bin, 0o755);

    const oldPath = process.env.PATH;
    process.env.PATH = `${dir}:${oldPath ?? ''}`;
    try {
      // The same call the weekly triage report starts from. On main the child is killed with
      // ENOBUFS at the 1 MiB default and gh() rethrows before its REST fallback.
      const out = await gh<{ data: string }>('repos/ecoffie/market-assassin/git/trees/main?recursive=1');
      expect(out.data).toHaveLength(bytes);
    } finally {
      process.env.PATH = oldPath;
    }
  });
});