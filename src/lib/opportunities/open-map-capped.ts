/**
 * Was the Open map's viewport truncated? (Bug Prevention Rule #11, the #1701 remainder for Maps Open.)
 *
 * `rawInView` is the SAM viewport query's exact count. When that count fails it is null = UNKNOWN, and the
 * old `(rawInView ?? 0) >= MAX_PINS` read it as "not capped" even when the page came back full. Unknown now
 * falls back to what we can see: a full page (rows returned === the cap) means the view was truncated.
 */
export function openViewCapped(args: {
  rawInView: number | null | undefined;
  rawRowsReturned: number;
  maxPins: number;
  dlaPinsReturned: number;
  dlaTotal: number;
}): boolean {
  const samCapped = typeof args.rawInView === 'number'
    ? args.rawInView >= args.maxPins
    : args.rawRowsReturned >= args.maxPins;
  return samCapped || args.dlaPinsReturned >= args.maxPins || args.dlaTotal > args.dlaPinsReturned;
}
