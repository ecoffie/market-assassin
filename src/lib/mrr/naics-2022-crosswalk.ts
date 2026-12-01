/**
 * NAICS 2017 codes retired in NAICS 2022, mapped to the 2022 code they were merged into.
 *
 * Why: SBA's size-standard table (13 CFR 121.201) uses NAICS 2022. A requirement or an older award still carrying a
 * 2017 code (e.g. 333318) found no size standard and no title, and §5 printed "Unknown" (Ralph's ACC-Orlando report,
 * 2026-11-29).
 *
 * Source: U.S. Census Bureau, 2017 NAICS to 2022 NAICS concordance (https://www.census.gov/naics/?68967). This table is
 * curated, deliberately small, and lists only clean merges: every listed 2017 code maps to exactly ONE 2022 code, so no
 * guess is needed. A retired code that is not listed here stays unresolved (Unknown), never matched to a sibling or
 * prefix code. Add an entry only from the concordance.
 */
export const NAICS_2022_MERGES: Readonly<Record<string, string>> = {
  // Commercial and service industry machinery manufacturing.
  '333314': '333310',
  '333316': '333310',
  '333318': '333310',
  // Automobile and light duty motor vehicle manufacturing.
  '336111': '336110',
  '336112': '336110',
  // Manufacturing and reproducing magnetic and optical media.
  '334613': '334610',
  '334614': '334610',
  // Coal mining.
  '212111': '212114',
  '212112': '212114',
  '212113': '212115',
  // Radio and television broadcasting (now "broadcasting and content providers").
  '515111': '516110',
  '515112': '516110',
  '515120': '516120',
};

export interface NaicsCurrent {
  /** The code to look up in 2022-based tables (the supplied code when it was not retired). */
  current: string;
  /** Set when the supplied code was retired: the plain sentence the report prints. */
  note: string | null;
}

/** Codes to include when measuring a market that spans the 2017 and 2022 NAICS vintages.
 *  A retired 2017 code includes itself and its 2022 successor, not its siblings.
 *  A 2022 code includes the 2017 codes that merged into it, so pre-2022 awards are not dropped.
 *  Anything else is only itself. */
export function naicsCodesForMarket(code: string): string[] {
  const c = String(code || '').trim();
  if (!c) return [];
  const successor = NAICS_2022_MERGES[c];
  if (successor) return [c, successor];
  const predecessors = Object.entries(NAICS_2022_MERGES).filter(([, into]) => into === c).map(([from]) => from);
  return predecessors.length ? [c, ...predecessors] : [c];
}

/**
 * When a 2017 code is measured together with its 2022 successor, awards coded to that successor
 * also include every other 2017 code that merged into it. Say so. Returns null when the code
 * has no such siblings.
 */
export function codedMarketOverstatement(naics: string): string | null {
  const requested = String(naics || '').trim();
  const successor = NAICS_2022_MERGES[requested];
  if (!successor) return null;
  const siblings = Object.entries(NAICS_2022_MERGES)
    .filter(([from, into]) => into === successor && from !== requested)
    .map(([from]) => from)
    .sort();
  if (!siblings.length) return null;
  const listed = siblings.length === 1 ? siblings[0] : `${siblings.slice(0, -1).join(', ')} and ${siblings[siblings.length - 1]}`;
  return `Post-2022 NAICS ${successor} data also includes the former ${listed} work, so the figure may overstate the ${requested} market.`;
}

export function currentNaics(code: string): NaicsCurrent {
  const c = String(code || '').trim();
  const merged = NAICS_2022_MERGES[c];
  if (!merged) return { current: c, note: null };
  return { current: merged, note: `NAICS ${c} was merged into ${merged} in NAICS 2022; the size standard and title are those of ${merged}.` };
}
