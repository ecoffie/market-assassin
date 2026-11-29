import { describe, it, expect } from 'vitest';
import { dedupePipelineRows, visiblePipelineRows, pipelineCounts } from './visibility';

describe('pipeline visibility — the Pipeline page rule, shared with get_my_pipeline', () => {
  it('same owner + notice_id is one pursuit; the newest created wins; owner falls back to user_email', () => {
    const rows = [
      { id: '1', notice_id: 'N1', owner_email: 'A@x.com', created_at: '2026-01-01', stage: 'tracking' },
      { id: '2', notice_id: 'n1', user_email: 'a@x.com', created_at: '2026-03-01', stage: 'bidding' },
      { id: '3', notice_id: 'N1', owner_email: 'b@x.com', created_at: '2026-01-01', stage: 'tracking' }, // other owner
    ];
    expect(dedupePipelineRows(rows).map((r) => r.id)).toEqual(['2', '3']);
  });
  it('no notice_id → keyed by title, then id', () => {
    const rows = [{ id: '1', title: 'Roof', created_at: '2026-01-01' }, { id: '2', title: 'roof ', created_at: '2026-02-01' }, { id: '3' }, { id: '4' }];
    expect(dedupePipelineRows(rows).map((r) => r.id)).toEqual(['2', '3', '4']);
  });
  it('archived rows are hidden AFTER the de-dupe; includeArchived keeps them', () => {
    const rows = [
      { id: 'old', notice_id: 'N', created_at: '2026-01-01', is_archived: false },
      { id: 'new', notice_id: 'N', created_at: '2026-02-01', is_archived: true },
      { id: 'live', notice_id: 'M', created_at: '2026-01-01', is_archived: null },
    ];
    expect(visiblePipelineRows(rows).map((r) => r.id)).toEqual(['live']);
    expect(visiblePipelineRows(rows, { includeArchived: true }).map((r) => r.id)).toEqual(['new', 'live']);
  });
  it('counts: completed = won / lost / no_bid; everything else active', () => {
    expect(pipelineCounts([{ stage: 'tracking' }, { stage: 'submitted' }, { stage: 'won' }, { stage: 'no_bid' }, { stage: null }])).toEqual({
      total: 5, active_total: 3, completed_total: 2, stage_counts: { tracking: 1, submitted: 1, won: 1, no_bid: 1, unknown: 1 },
    });
  });
});
