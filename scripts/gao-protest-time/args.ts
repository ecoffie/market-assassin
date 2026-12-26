/** Study 5: command-line options shared by history.mts and score.mts. Pure, so they can be tested. */

/** --pass -> the suffix of the files that pass reads and writes. */
const PASS_SUFFIX: Record<string, 'v2' | 'v2b' | 'v2c' | 'v3'> = {
  '': 'v2',
  b: 'v2b', // protocol v2 amendment 1
  sam: 'v2c', // protocol v2 amendment 2: SAM award notices (identify-sam.mts)
  c: 'v3', // protocol v3 amendment 2: wider population
};

export function passSuffix(argv: string[]): 'v2' | 'v2b' | 'v2c' | 'v3' {
  const i = argv.indexOf('--pass');
  const pass = i >= 0 ? argv[i + 1] ?? '(missing)' : '';
  if (!Object.hasOwn(PASS_SUFFIX, pass)) throw new Error(`unknown --pass ${pass}: use b, sam or c`);
  return PASS_SUFFIX[pass];
}

/** Minutes to wait for downloads. Default 90. (indexOf -1 used to read argv[0], e.g. "--pass" -> NaN.) */
export function maxWaitMinutes(argv: string[]): number {
  const i = argv.indexOf('--max-wait-min');
  const min = i >= 0 ? Number(argv[i + 1]) : 90;
  if (!Number.isFinite(min) || min <= 0) throw new Error('--max-wait-min must be a positive number of minutes');
  return min;
}
