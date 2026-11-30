import { describe, expect, it } from 'vitest';
import { INSTITUTE_PAPERS } from './papers-registry';

// Published Institute papers are public, government-facing pages. Internal editorial and legal guidance
// (a litigation note, "use their number", publishing checklists) leaked into /institute/mls-problem once.
const INTERNAL_MARKERS = [
  'Handle with counsel',
  'Usage rules',
  'Use their number',
  'verify pricing before publishing',
  'internal evidence reference',
  'Date every claim',
];

describe('published Institute papers carry no internal notes', () => {
  it('has papers to check', () => {
    expect(INSTITUTE_PAPERS.length).toBeGreaterThan(0);
  });
  for (const { meta, markdown } of INSTITUTE_PAPERS) {
    it(`${meta.slug ?? meta.title}: no internal marker in the body`, () => {
      for (const m of INTERNAL_MARKERS) expect(markdown.toLowerCase(), `contains "${m}"`).not.toContain(m.toLowerCase());
    });
  }
});
