import { describe, expect, it } from 'vitest';
import { keepLinkedToOpportunities } from './linked-items';

describe('keepLinkedToOpportunities', () => {
  const ids = new Set<string | undefined>(['kept', undefined, '']);

  it('keeps only items whose sourceId names a kept opportunity', () => {
    const r = keepLinkedToOpportunities([{ sourceId: 'kept' }, { sourceId: 'removed' }], ids);
    expect(r).toEqual({ kept: [{ sourceId: 'kept' }], dropped: 1 });
  });

  it('leaves out an item with no usable link, even when the kept set holds an opportunity with no id', () => {
    const r = keepLinkedToOpportunities([{}, { sourceId: '' }, { sourceId: 7 }, { sourceId: null }], ids);
    expect(r).toEqual({ kept: [], dropped: 4 });
  });

  it('reads a missing list as no items', () => {
    expect(keepLinkedToOpportunities(undefined, ids)).toEqual({ kept: [], dropped: 0 });
    expect(keepLinkedToOpportunities(null, ids)).toEqual({ kept: [], dropped: 0 });
  });
});
