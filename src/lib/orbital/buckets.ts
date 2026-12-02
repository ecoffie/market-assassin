/**
 * Owner decision vs technical clearance. Deterministic from GitHub state and the merge tier.
 * A free-text status row cannot move a PR into Needs you.
 *
 * Owner decision: verify is green on this head, an approving review is on this head, Codex has approved
 * when the tier needs it, nothing is in conflict or behind, nobody has changes requested, and Eric has
 * not already recorded owner approval. Only then is the PR ready for Eric.
 * Anything else that we could read is technical clearance (Max's station), not Needs you.
 * Unreadable verify, tier, or owner-approval app state is unknown, never counted as ready.
 */

import type { MergeTier } from '@/lib/release/merge-tier';
import type { OwnerApprovalState } from './state';

export type DecisionBucket = 'owner' | 'technical' | 'unknown';

export interface BucketFacts {
  verify: 'success' | 'failure' | 'pending' | 'missing' | 'unknown';
  draft: boolean;
  /** false = conflicts. null = GitHub has not computed it. */
  mergeable: boolean | null;
  /** PR head is behind main (needs a rebase) when known. */
  behind: boolean | null;
  changesRequested: boolean;
  /** An APPROVED review on this exact head. */
  independentReview: boolean;
  codexApproved: boolean;
  tier: MergeTier | null;
  needsCodex: boolean;
  needsOwner: boolean;
  ownerApproval: OwnerApprovalState;
}

export interface BucketResult {
  bucket: DecisionBucket;
  /** Empty when the PR is an owner decision. */
  outstanding: string[];
  tierReason: string | null;
}

export function decisionBucket(f: BucketFacts): BucketResult {
  const tierReason = f.tier ? `${f.tier}${f.needsOwner ? ' needs Eric' : ''}${f.needsCodex ? ' and Codex' : ''}` : null;
  if (f.verify === 'unknown' || f.tier === null) {
    return { bucket: 'unknown', outstanding: ['GitHub state for this head was not read'], tierReason };
  }
  const outstanding: string[] = [];
  if (f.draft) outstanding.push('draft');
  if (f.verify === 'failure') outstanding.push('verify failed');
  else if (f.verify === 'pending') outstanding.push('verify running');
  else if (f.verify !== 'success') outstanding.push('verify missing');
  if (f.mergeable === null) outstanding.push('mergeability not computed');
  else if (f.mergeable === false) outstanding.push('conflicts with main');
  if (f.behind === true) outstanding.push('rebase onto main');
  if (f.changesRequested) outstanding.push('changes requested');
  if (!f.independentReview) outstanding.push('independent review pending');
  if (f.needsCodex && !f.codexApproved) outstanding.push('Codex review pending');
  if (f.ownerApproval === 'unknown') outstanding.push('owner approval was not read');
  if (f.ownerApproval === 'approved') outstanding.push('owner approval already recorded');
  if (f.ownerApproval === 'declined') outstanding.push('owner declined this commit');
  if (outstanding.length === 0 && f.needsOwner) return { bucket: 'owner', outstanding: [], tierReason };
  return { bucket: 'technical', outstanding, tierReason };
}
