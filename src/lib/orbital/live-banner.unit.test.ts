import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BANNER_MS, SHIPPED_TODAY_DEF, bannerFor, diffMerged, makeQueue, newSeen } from '../../app/admin/orbital/live-banner.js';

const T0 = Date.parse('2026-11-29T21:00:00Z'); // page opened
const before = '2026-11-29T14:00:00Z', after = '2026-11-29T21:20:00Z';
const pr = (number: number, merged_at: string, in_prod: boolean | null, title = 'PR ' + number) => ({ number, title, merged_at, in_prod });
const scene = () => readFileSync(join(__dirname, '../../..', 'src/app/admin/orbital/orbital-scene.js'), 'utf8');

describe('announce a merge once, and only if it merged after the page opened', () => {
  it('regression (#2705 at 21:36Z): an old merge whose in_prod flips unknown -> true is NOT announced', () => {
    const seen = newSeen();
    expect(diffMerged(seen, [pr(2705, before, true)], T0)).toEqual([]); // first snapshot records
    expect(diffMerged(seen, [pr(2705, before, null)], T0)).toEqual([]); // compare failed: unknown
    expect(diffMerged(seen, [pr(2705, before, true)], T0)).toEqual([]); // the old page announced it here
  });
  it('an old merge that drops out of the 24 h window and is re-admitted is NOT announced', () => {
    const seen = newSeen();
    diffMerged(seen, [pr(2705, before, true)], T0);
    expect(diffMerged(seen, [], T0)).toEqual([]);
    expect(diffMerged(seen, [pr(2705, before, true)], T0)).toEqual([]);
  });
  it('even an old merge first seen after load is not news', () => {
    const seen = newSeen();
    diffMerged(seen, [], T0);
    expect(diffMerged(seen, [pr(2700, before, true)], T0)).toEqual([]);
  });
  it('a fresh merge: amber "merged" once, then green "live" once, never again', () => {
    const seen = newSeen();
    diffMerged(seen, [], T0);
    expect(diffMerged(seen, [pr(2744, after, false, 'Ask Mindy')], T0)).toEqual([{ kind: 'merged', number: 2744, title: 'Ask Mindy' }]);
    expect(diffMerged(seen, [pr(2744, after, false)], T0)).toEqual([]);
    expect(diffMerged(seen, [pr(2744, after, true, 'Ask Mindy')], T0)).toEqual([{ kind: 'live', number: 2744, title: 'Ask Mindy' }]);
    expect(diffMerged(seen, [pr(2744, after, true)], T0)).toEqual([]);
    expect(diffMerged(seen, [pr(2744, after, null)], T0)).toEqual([]); // unknown blip
    expect(diffMerged(seen, [pr(2744, after, true)], T0)).toEqual([]); // and back: still never re-announced
  });
  it('a fresh merge already live on its first sighting is announced live once; unknown in_prod announces nothing', () => {
    const seen = newSeen();
    diffMerged(seen, [], T0);
    expect(diffMerged(seen, [pr(2750, after, null)], T0)).toEqual([]);
    expect(diffMerged(seen, [pr(2750, after, true)], T0).map((e) => e.kind)).toEqual(['live']);
  });
  it('a GitHub outage (no merged list) neither announces nor forgets', () => {
    const seen = newSeen();
    diffMerged(seen, [pr(1, before, true)], T0);
    expect(diffMerged(seen, undefined, T0)).toEqual([]);
    expect(diffMerged(seen, [pr(1, before, true)], T0)).toEqual([]);
  });
});

describe('banner wording', () => {
  const at = new Date('2026-11-29T21:36:00Z');
  it('live: rocket, number and title cut near 60 characters, then "live on getmindy.ai · time"', () => {
    const b = bannerFor({ kind: 'live', number: 2744, title: 'Ask Mindy: extended regression prompts for the research mode and the documents engine' }, at, 'America/New_York');
    expect(b.tone).toBe('live');
    expect(b.line1.startsWith('\u{1F680} Live · #2744 Ask Mindy: extended regression')).toBe(true);
    expect(b.line1.endsWith('…')).toBe(true);
    expect(b.line1.length).toBeLessThan(80);
    expect(b.line2).toBe('live on getmindy.ai · 4:36 PM');
    expect(b.href).toBe('https://github.com/ecoffie/market-assassin/pull/2744');
    expect(JSON.stringify(b)).not.toMatch(/production contains the merge/);
  });
  it('merged but not in production: amber "Merged · going live…"', () => {
    const b = bannerFor({ kind: 'merged', number: 2780, title: 'Writer' }, at, 'America/New_York');
    expect(b).toMatchObject({ tone: 'merged', line1: 'Merged · going live… · #2780 Writer', line2: 'waiting for production · 4:36 PM' });
  });
});

describe('one banner at a time', () => {
  it('queues the rest and shows each for about 8 seconds', () => {
    const shown: string[] = [], timers: Array<{ f: () => void; ms: number }> = [];
    let hides = 0;
    const q = makeQueue((b: { line1: string }) => shown.push(b.line1), () => { hides++; }, (f: () => void, ms: number) => { timers.push({ f, ms }); });
    q.push({ line1: 'a' }); q.push({ line1: 'b' }); q.push({ line1: 'c' });
    expect(shown).toEqual(['a']);
    expect(timers[0].ms).toBe(BANNER_MS);
    expect(BANNER_MS).toBe(8000);
    timers[0].f(); expect(shown).toEqual(['a', 'b']); expect(hides).toBe(1);
    timers[1].f(); timers[2].f(); expect(shown).toEqual(['a', 'b', 'c']); expect(q.size).toBe(0);
  });
});

describe('the scene is wired to these rules', () => {
  const src = scene();
  it('announces through diffMerged and the queue, never the old per-snapshot set', () => {
    expect(src).toMatch(/import \* as LB from '\.\/live-banner\.js';/);
    expect(src).toMatch(/LB\.diffMerged\(liveSeen, gh && gh\.merged, PAGE_START\)/);
    expect(src).toMatch(/banners\.push\(LB\.bannerFor\(ev, new Date\(\)\)\)/);
    expect(src).not.toMatch(/production contains the merge'\)/);
  });
  it('shipped today is the server count only (no local ticks) with a stated ET definition', () => {
    expect(src).not.toMatch(/tickShipped|holdCount/);
    expect(src).toMatch(/shippedShown = c && typeof c\.shipped_today_et === 'number' \? c\.shipped_today_et : null/);
    expect(src).toMatch(/getElementById\('shipHint'\)\.title = LB\.SHIPPED_TODAY_DEF/);
    expect(SHIPPED_TODAY_DEF).toMatch(/today \(ET\)/);
    expect(src).toMatch(/title=\\"PRs merged into main today \(ET\)\\"/);
  });
  it('the banner is a link to the PR (click opens it), green or amber', () => {
    expect(src).toMatch(/<a class=\\"livebn\\" id=\\"liveBanner\\" target=\\"_blank\\" rel=\\"noopener\\"/);
    expect(src).toMatch(/\.livebn\.merged\{/);
  });
});
