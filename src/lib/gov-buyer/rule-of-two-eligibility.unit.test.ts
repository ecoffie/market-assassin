/**
 * Gov-buyer audit 2026-11-30 #2 / #5 and MRR audit M3: who counts toward the Rule of Two.
 *
 * #2: the NAICS size test applied ONLY to a general small-business set-aside, so an 8(a) / HUBZone / SDVOSB / WOSB /
 *     no-set-aside count included firms SAM marks other-than-small for the NAICS.
 * #5: a firm whose set-aside certification had expired stayed in the count after certificationCurrency stripped it.
 * M3: "capable" did not require any award under the target NAICS; other-NAICS volume and agency breadth reached 45.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ruleOfTwoEligibility, scoreEntity, sortScoredForReport } from './market-research';

const src = readFileSync(join(__dirname, 'market-research.ts'), 'utf8');

const recent = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
const bigOtherNaics = { totalObligated: 50_000_000, awardCount: 40, distinctAgencyCount: 4, lastActionDate: recent, wonTargetNaics: false };

describe('M3: capable needs an award under the target NAICS', () => {
  it('a big performer with NO target-NAICS award is at most emerging (red on the old scorer)', () => {
    const r = scoreEntity(['8(a)'], '541512', ['541512', '561720'], '561720', '8(a)', bigOtherNaics);
    expect(r.score).toBeGreaterThanOrEqual(45);   // the score is unchanged…
    expect(r.tier).toBe('emerging');              // …but it is not "capable" of THIS work
  });

  it('the same firm WITH a target-NAICS award keeps its tier', () => {
    const r = scoreEntity(['8(a)'], '561720', ['561720'], '561720', '8(a)', { ...bigOtherNaics, wonTargetNaics: true });
    expect(['active_performer', 'capable']).toContain(r.tier);
  });

  it('no activity stays registered_only / emerging as before', () => {
    expect(['registered_only', 'emerging']).toContain(scoreEntity([], '561720', ['561720'], '561720', undefined, null).tier);
  });
});

describe('#2 / #5: ruleOfTwoEligibility', () => {
  const capable = { tier: 'capable' as const, sizeStatus: 'Y' as const, requiredCert: null, currentCerts: [] };

  it('a capable, small firm counts', () => {
    expect(ruleOfTwoEligibility(capable)).toEqual({ counts: true, exclusion: null });
  });

  it('other-than-small for the NAICS never counts, whatever the set-aside (red: 8(a) used to skip the size test)', () => {
    expect(ruleOfTwoEligibility({ ...capable, sizeStatus: 'N', requiredCert: '8(a)', currentCerts: ['8(a)'] }))
      .toEqual({ counts: false, exclusion: 'not_small_for_naics' });
  });

  it('size not stated and SBA exceptions are UNKNOWN exclusions', () => {
    expect(ruleOfTwoEligibility({ ...capable, sizeStatus: null }).exclusion).toBe('size_not_stated');
    expect(ruleOfTwoEligibility({ ...capable, sizeStatus: 'E' }).exclusion).toBe('size_exception');
  });

  it('an expired set-aside certification does not count (#5)', () => {
    expect(ruleOfTwoEligibility({ ...capable, requiredCert: 'HUBZone', currentCerts: [] }))
      .toEqual({ counts: false, exclusion: 'certification_not_current' });
    expect(ruleOfTwoEligibility({ ...capable, requiredCert: 'HUBZone', currentCerts: ['HUBZone'] }).counts).toBe(true);
  });

  it('emerging and registered_only never count and carry no exclusion reason', () => {
    expect(ruleOfTwoEligibility({ ...capable, tier: 'emerging' })).toEqual({ counts: false, exclusion: null });
    expect(ruleOfTwoEligibility({ ...capable, tier: 'registered_only' })).toEqual({ counts: false, exclusion: null });
  });
});

describe('engine wiring (source guards)', () => {
  it('capableDepth is the count of firms that pass ruleOfTwoEligibility', () => {
    expect(src).toContain('const capableDepth = countedCapable;');
    expect(src).toContain('scored.filter((s) => s.countsTowardRuleOfTwo).length');
  });

  it('the size test runs for every set-aside: requiredCert only for certification set-asides, size always', () => {
    expect(src).toContain("requiredCert: setAsideRaw && !isGeneralSmallBusiness ? setAsideRaw : null,");
  });

  it('a capable firm excluded for an unknown size blocks not_met', () => {
    expect(src).toMatch(/exhaustive && !unresolvedExceptions && unresolvedSampleExclusions === 0\) \? 'not_met'/);
  });

  it('the engine orders its exported list with sortScoredForReport, not by score alone', () => {
    // Without this guard the helper's own tests pass even if the old `scored.sort((a, b) => b.score - a.score)` comes
    // back, which brings back the Codex P1 failure (MRR §11/§12 see no capable suppliers). Max's review on #2859.
    expect(src).toContain('sortScoredForReport(scored);');
    expect(src).not.toMatch(/scored\.sort\(/);
  });

  it('the cache version was bumped for the new ScoredEntity shape and the new list order', () => {
    expect(src).toContain("'gov-buyer:mr:v7'");
    expect(src).not.toContain("'gov-buyer:mr:v6',");
  });
});

describe('display reconciliation (Reviewer A / B on #2859)', () => {
  it('scoreEntity reports the M3 demotion so it can be counted', async () => {
    const r = scoreEntity(['8(a)'], '541512', ['541512', '561720'], '561720', '8(a)', bigOtherNaics);
    expect(r.demotedNoTargetNaics).toBe(true);
    expect(scoreEntity([], '561720', ['561720'], '561720', undefined, null).demotedNoTargetNaics).toBe(false);
  });

  it('memo §3 reconciles the tier tallies with the Rule-of-Two count, with plain reasons', async () => {
    const { ruleOfTwoCountLine, ruleOfTwoCell } = await import('./memo-model');
    const line = ruleOfTwoCountLine({
      capableDepth: 2,
      query: { naics: '541330', setAside: 'SDVOSB' },
      ruleOfTwoExclusions: { not_small_for_naics: 1, size_exception: 5, size_not_stated: 0, certification_not_current: 0, no_award_in_target_naics: 3 },
    });
    expect(line).toBe('Counted toward the Rule of Two: 2 (capable tier, small for NAICS 541330, SDVOSB certification not known to be expired). '
      + 'Not counted: 1 not small for this NAICS in SAM; 5 SBA size exception (not evaluated); 3 no award in this NAICS.');
    expect(ruleOfTwoCell({ countsTowardRuleOfTwo: true, ruleOfTwoExclusion: null })).toBe('Counted');
    expect(ruleOfTwoCell({ countsTowardRuleOfTwo: false, ruleOfTwoExclusion: 'size_exception' })).toBe('Not counted: SBA size exception (not evaluated)');
    expect(ruleOfTwoCell({ countsTowardRuleOfTwo: false, ruleOfTwoExclusion: null })).toBe('—');
  });

  it('general small business does not claim a certification test', async () => {
    const { ruleOfTwoCountLine } = await import('./memo-model');
    const line = ruleOfTwoCountLine({ capableDepth: 3, query: { naics: '561720', setAside: 'Small Business' }, ruleOfTwoExclusions: null as never });
    expect(line).toBe('Counted toward the Rule of Two: 3 (capable tier, small for NAICS 561720).');
  });

  it('the memo and CSV carry the Rule-of-Two column; Emerging no longer says "limited past performance"', () => {
    const memo = readFileSync(join(__dirname, 'memo-model.ts'), 'utf8');
    const csv = readFileSync(join(__dirname, 'supplier-activation.ts'), 'utf8');
    expect(memo).toContain("headers: ['Business', 'State', 'Tier', 'Rule of Two',");
    expect(memo).toContain('ruleOfTwoCountLine(r),');
    expect(memo).not.toContain('Emerging (qualified, registered, limited past performance)');
    expect(csv).toContain("'Why Matched', 'Rule of Two',");
    expect(csv).toContain('c.whyMatched, c.ruleOfTwo,');
  });
});

describe('export order (Codex review on #2859)', () => {
  const f = (name: string, score: number, tier: 'active_performer' | 'capable' | 'emerging' | 'registered_only', counts: boolean) =>
    ({ name, score, tier, countsTowardRuleOfTwo: counts });
  it('firms that count come before demoted high scorers, so a capped list never hides them', () => {
    const list = [
      f('registered', 95, 'registered_only', false),
      f('demoted-other-naics', 90, 'emerging', false),
      f('excluded-capable', 80, 'capable', false),
      f('counted-low', 60, 'capable', true),
      f('counted-high', 70, 'active_performer', true),
    ];
    const out = sortScoredForReport(list).map((x) => x.name);
    expect(out).toEqual(['counted-high', 'counted-low', 'excluded-capable', 'demoted-other-naics', 'registered']);
    expect(out.slice(0, 2)).toEqual(['counted-high', 'counted-low']);
  });
  it('15 demoted high scorers no longer push counted firms past a 15-firm cap, and nothing is dropped', () => {
    const demoted = Array.from({ length: 15 }, (_, i) => f(`d${i}`, 99 - i, 'emerging', false));
    const counted = [f('c1', 40, 'capable', true), f('c2', 30, 'capable', true)];
    const out = sortScoredForReport([...demoted, ...counted]);
    expect(out).toHaveLength(17);
    expect(out.slice(0, 15).filter((x) => x.countsTowardRuleOfTwo)).toHaveLength(2);
  });
  it('inside a band the order is still score descending', () => {
    const out = sortScoredForReport([f('a', 10, 'capable', true), f('b', 50, 'capable', true), f('c', 30, 'capable', true)]).map((x) => x.name);
    expect(out).toEqual(['b', 'c', 'a']);
  });
});

it('renders an unmeasured capable count separately from a measured zero in the memo', async () => {
  const { ruleOfTwoCountLine } = await import('./memo-model');
  const research = { capableDepth: 0, query: { naics: '561720' }, ruleOfTwoExclusions: null as never };
  expect(ruleOfTwoCountLine({ ...research, dataDegraded: true })).toContain('not measured');
  expect(ruleOfTwoCountLine({ ...research, dataDegraded: false })).toContain('Rule of Two: 0');
});
