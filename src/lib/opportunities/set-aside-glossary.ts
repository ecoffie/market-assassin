/**
 * Plain-English meaning of the set-aside labels that appear on Mindy's MCP results.
 *
 * Why: on a customer call a rep read "Full and Open" on a Coming soon (forecast) row as "open to bid now".
 * It means full and open COMPETITION (FAR Part 6): the buy is not reserved for small business. Whether a
 * solicitation is posted is a separate fact (the horizon / notice type), never the set-aside.
 *
 * The groups are the ones forecast free text is classified into (forecast-set-aside-filter.ts RULES:
 * NONE · SB · 8A · HZ · SDVOSB · VOSB · VSB · WOSB). Only standard FAR meanings, one line each; any other
 * label is read literally, never guessed.
 */
export const SET_ASIDE_GLOSSARY: readonly string[] = [
  'Full and Open / Unrestricted / No set-aside / Other Than Small Business: any business, large or small, can compete; not reserved for small business (FAR Part 6). It does NOT mean open for bids now: whether a solicitation is posted is a separate fact.',
  'TBD / To be determined / blank: the agency has not decided or not stated the set-aside yet. Say "not decided yet", never "full and open".',
  'Small Business (total or partial): only small businesses under the NAICS size standard can compete for the set-aside part (FAR 19.5).',
  '8(a): only firms in the SBA 8(a) Business Development program can compete (FAR 19.8).',
  'HUBZone: only SBA-certified HUBZone small businesses can compete (FAR 19.13).',
  'SDVOSB: only service-disabled veteran-owned small businesses can compete (FAR 19.14).',
  'VOSB / Veteran: only veteran-owned small businesses can compete (a VA Veterans First set-aside).',
  'WOSB / EDWOSB: only women-owned (or economically disadvantaged women-owned) small businesses can compete, in eligible NAICS (FAR 19.15).',
];

/** One host-facing line: the glossary, plus how to treat a label it does not cover. */
export const SET_ASIDE_PLAIN_MEANING =
  'SET-ASIDE PLAIN MEANING: a set-aside says WHO may compete, not WHEN. When a user asks what a set-aside label means, use these: '
  + SET_ASIDE_GLOSSARY.join(' · ')
  + ' · Any other label: read it as written and do not guess its meaning.';
