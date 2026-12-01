import { describe, expect, it } from 'vitest';
import { decisionBucket, type BucketFacts } from './buckets';

const ready = (over: Partial<BucketFacts> = {}): BucketFacts => ({
  verify: 'success',
  draft: false,
  mergeable: true,
  behind: false,
  changesRequested: false,
  independentReview: true,
  codexApproved: true,
  tier: 'HIGH',
  needsCodex: true,
  needsOwner: true,
  ownerApproval: 'none',
  ...over,
});

describe('owner decision vs technical clearance', () => {
  it('a HIGH PR with verify, independent review, and Codex is an owner decision with nothing outstanding', () => {
    const r = decisionBucket(ready());
    expect(r.bucket).toBe('owner');
    expect(r.outstanding).toEqual([]);
  });

  it('a HIGH PR without Codex stays out of Needs you', () => {
    const r = decisionBucket(ready({ codexApproved: false }));
    expect(r.bucket).toBe('technical');
    expect(r.outstanding).toContain('Codex review pending');
  });

  it('CI, changes requested, conflicts, and a missing review are technical, not owner decisions', () => {
    expect(decisionBucket(ready({ verify: 'failure' })).bucket).toBe('technical');
    expect(decisionBucket(ready({ verify: 'pending' })).outstanding).toContain('verify running');
    expect(decisionBucket(ready({ changesRequested: true })).outstanding).toContain('changes requested');
    expect(decisionBucket(ready({ mergeable: false })).outstanding).toContain('conflicts with main');
    expect(decisionBucket(ready({ behind: true })).outstanding).toContain('rebase onto main');
    expect(decisionBucket(ready({ independentReview: false })).outstanding).toContain('independent review pending');
  });

  it('LOW does not need Eric once review and verify are green, so it is not Needs you', () => {
    expect(decisionBucket(ready({ tier: 'LOW', needsCodex: false, needsOwner: false, codexApproved: false })).bucket).toBe('technical');
  });

  it('Eric-only needs Eric and does not need Codex', () => {
    const r = decisionBucket(ready({ tier: 'ERIC_ONLY', needsCodex: false, needsOwner: true, codexApproved: false }));
    expect(r.bucket).toBe('owner');
    expect(r.outstanding).toEqual([]);
  });

  it('an already-approved head is not still an owner decision', () => {
    expect(decisionBucket(ready({ ownerApproval: 'approved' })).bucket).toBe('technical');
  });

  it('unreadable verify or tier is unknown, never an owner decision', () => {
    expect(decisionBucket(ready({ verify: 'unknown' })).bucket).toBe('unknown');
    expect(decisionBucket(ready({ tier: null, needsCodex: false, needsOwner: false })).bucket).toBe('unknown');
  });
});
