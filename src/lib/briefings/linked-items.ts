/**
 * Keep only the items (teaming plays, market signals) that name, by id, an opportunity the customer is being shown.
 * An item with no `sourceId` is left out: its wording may mention an agency, but wording is never used as proof.
 */
export function keepLinkedToOpportunities<T extends { sourceId?: unknown }>(
  items: T[] | null | undefined,
  opportunityIds: ReadonlySet<string | undefined>,
): { kept: T[]; dropped: number } {
  const all = Array.isArray(items) ? items : [];
  const kept = all.filter((i) => typeof i?.sourceId === 'string' && i.sourceId !== '' && opportunityIds.has(i.sourceId));
  return { kept, dropped: all.length - kept.length };
}
