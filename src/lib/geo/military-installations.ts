/**
 * US military installations → the state they are in.
 *
 * Why: the "stated filters only" guard (src/lib/chat/stated-filters.ts) drops a state the conversation does not
 * imply. It knew states by name, code and city, but most bases are not cities in Mindy's city list, and the
 * renamed Army posts (Fort Cavazos, Fort Novosel, Fort Gregg-Adams...) are in no list at all. So "HVAC work at
 * Fort Cavazos" with a correct state=TX ran nationwide (P9 argument-building study, 2026-12-16).
 *
 * This table only ADDS implied states, so it can only make that guard keep more. It never adds a filter.
 * Names are matched case-insensitively as whole words; "Ft." counts as "Fort", and hyphens count as spaces.
 * Both names of a renamed post are listed, because customers and SAM records use either.
 */
const BY_STATE: Record<string, string[]> = {
  AK: ['Joint Base Elmendorf-Richardson', 'JBER', 'Elmendorf AFB', 'Fort Richardson', 'Fort Wainwright', 'Eielson AFB', 'Fort Greely'],
  AL: ['Fort Novosel', 'Fort Rucker', 'Redstone Arsenal', 'Maxwell AFB', 'Anniston Army Depot'],
  AR: ['Little Rock AFB'],
  AZ: ['Fort Huachuca', 'Davis-Monthan AFB', 'Luke AFB', 'Yuma Proving Ground', 'MCAS Yuma'],
  CA: ['Camp Pendleton', 'Fort Irwin', 'Edwards AFB', 'Vandenberg AFB', 'Vandenberg SFB', 'Travis AFB', 'Beale AFB', 'Los Angeles AFB', 'Naval Base San Diego', 'Naval Base Coronado', 'MCAS Miramar', 'Twentynine Palms', 'China Lake', 'Point Mugu', 'Port Hueneme', 'Presidio of Monterey', 'Fort Hunter Liggett'],
  CO: ['Fort Carson', 'Peterson AFB', 'Peterson SFB', 'Schriever AFB', 'Schriever SFB', 'Buckley AFB', 'Buckley SFB', 'Air Force Academy'],
  CT: ['Subase New London'],
  DC: ['Joint Base Anacostia-Bolling', 'JBAB', 'Bolling AFB', 'Fort McNair'],
  DE: ['Dover AFB'],
  FL: ['Eglin AFB', 'MacDill AFB', 'MacDill', 'Tyndall AFB', 'Hurlburt Field', 'Patrick AFB', 'Patrick SFB', 'NAS Jacksonville', 'Naval Station Mayport', 'NAS Pensacola', 'NAS Whiting Field', 'Camp Blanding'],
  GA: ['Fort Moore', 'Fort Benning', 'Fort Eisenhower', 'Fort Gordon', 'Fort Stewart', 'Hunter Army Airfield', 'Robins AFB', 'Moody AFB', 'Kings Bay', 'MCLB Albany'],
  HI: ['Joint Base Pearl Harbor-Hickam', 'JBPHH', 'Hickam AFB', 'Pearl Harbor', 'Schofield Barracks', 'Fort Shafter', 'MCB Hawaii', 'Kaneohe Bay'],
  ID: ['Mountain Home AFB'],
  IL: ['Scott AFB', 'Rock Island Arsenal', 'Naval Station Great Lakes'],
  IN: ['NSWC Crane'],
  KS: ['Fort Riley', 'Fort Leavenworth', 'McConnell AFB'],
  KY: ['Fort Campbell', 'Fort Knox', 'Blue Grass Army Depot'],
  LA: ['Fort Johnson', 'Fort Polk', 'Barksdale AFB'],
  MA: ['Hanscom AFB', 'Natick Soldier Systems Center'],
  MD: ['Fort Meade', 'Fort George G. Meade', 'Fort George Meade', 'Fort Detrick', 'Aberdeen Proving Ground', 'Joint Base Andrews', 'Andrews AFB', 'NAS Patuxent River', 'Pax River', 'Naval Support Activity Bethesda', 'Walter Reed', 'Naval Academy', 'NSWC Indian Head'],
  ME: ['Portsmouth Naval Shipyard'],
  MO: ['Fort Leonard Wood', 'Whiteman AFB'],
  MS: ['Keesler AFB', 'Columbus AFB', 'Camp Shelby'],
  MT: ['Malmstrom AFB'],
  NC: ['Fort Bragg', 'Fort Liberty', 'Camp Lejeune', 'MCAS Cherry Point', 'Seymour Johnson AFB', 'Pope Army Airfield'],
  ND: ['Minot AFB', 'Grand Forks AFB'],
  NE: ['Offutt AFB'],
  NH: ['Portsmouth Naval Shipyard'],
  NJ: ['Joint Base McGuire-Dix-Lakehurst', 'JBMDL', 'Fort Dix', 'McGuire AFB', 'Picatinny Arsenal', 'Naval Weapons Station Earle'],
  NM: ['Kirtland AFB', 'Holloman AFB', 'Cannon AFB', 'White Sands Missile Range'],
  NV: ['Nellis AFB', 'Creech AFB', 'NAS Fallon'],
  NY: ['Fort Drum', 'West Point', 'Fort Hamilton'],
  OH: ['Wright-Patterson AFB', 'Wright-Patterson', 'WPAFB'],
  OK: ['Fort Sill', 'Tinker AFB', 'Vance AFB', 'Altus AFB', 'McAlester Army Ammunition Plant'],
  PA: ['Tobyhanna Army Depot', 'Letterkenny Army Depot', 'Carlisle Barracks', 'NSA Mechanicsburg'],
  SC: ['Fort Jackson', 'Shaw AFB', 'Joint Base Charleston', 'Parris Island', 'MCAS Beaufort'],
  SD: ['Ellsworth AFB'],
  TN: ['Fort Campbell', 'Arnold AFB', 'NSA Mid-South', 'Millington'],
  TX: ['Fort Cavazos', 'Fort Hood', 'Fort Bliss', 'Joint Base San Antonio', 'JBSA', 'Lackland AFB', 'Randolph AFB', 'Fort Sam Houston', 'Dyess AFB', 'Goodfellow AFB', 'Laughlin AFB', 'Sheppard AFB', 'Red River Army Depot', 'Corpus Christi Army Depot', 'NAS Corpus Christi', 'NAS Kingsville'],
  UT: ['Hill AFB', 'Dugway Proving Ground', 'Tooele Army Depot'],
  VA: ['Fort Gregg-Adams', 'Fort Lee', 'Fort Belvoir', 'Fort Barfoot', 'Fort Pickett', 'Fort Walker', 'Fort A.P. Hill', 'Fort AP Hill', 'Fort Eustis', 'Joint Base Langley-Eustis', 'JBLE', 'Langley AFB', 'Naval Station Norfolk', 'Norfolk Naval Shipyard', 'NAS Oceana', 'Dam Neck', 'Little Creek', 'MCB Quantico', 'Quantico', 'Dahlgren', 'Wallops Island', 'Joint Base Myer-Henderson Hall', 'Fort Myer'],
  WA: ['Joint Base Lewis-McChord', 'JBLM', 'Fort Lewis', 'McChord AFB', 'Fairchild AFB', 'Naval Base Kitsap', 'Bangor', 'Puget Sound Naval Shipyard', 'NAS Whidbey Island'],
  WY: ['F.E. Warren AFB', 'FE Warren AFB', 'Warren AFB'],
};

/**
 * Upper-case, normalize military installation prefixes/suffixes, and collapse non-alphanumeric runs to one space.
 * "FT"/"FT." becomes "FORT" only outside measurement contexts ("500 sq ft hood" must not become "FORT HOOD").
 */
function norm(s: string): string {
  return ` ${String(s || '')
    .toUpperCase()
    .replace(/(?<!\b(?:SQ|SQUARE|CU|CUBIC|LIN|LINEAR|LF)\.?[ \t]*)(?<!\d[ \t-]+)\bFT\.?(?=\s|[A-Z])/g, 'FORT ')
    .replace(/\bAIR\s+FORCE\s+BASES?\b/g, 'AFB')
    .replace(/\bSPACE\s+FORCE\s+BASES?\b/g, 'SFB')
    .replace(/\bAFBS\b/g, 'AFB')
    .replace(/\bSFBS\b/g, 'SFB')
    .replace(/\bNAVAL\s+AIR\s+STATIONS?\b/g, 'NAS')
    .replace(/\bMARINE\s+CORPS\s+AIR\s+STATIONS?\b/g, 'MCAS')
    .replace(/\bMARINE\s+CORPS\s+BASES?\b/g, 'MCB')
    .replace(/\bMARINE\s+CORPS\s+LOGISTICS\s+BASES?\b/g, 'MCLB')
    .replace(/\bNAVAL\s+SUPPORT\s+ACTIVIT(?:Y|IES)\b/g, 'NSA')
    .replace(/\bNAVAL\s+SUBMARINE\s+BASES?\b/g, 'SUBASE')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim()} `;
}

let TABLE: Array<{ key: string; state: string }> | null = null;
function table(): Array<{ key: string; state: string }> {
  if (!TABLE) TABLE = Object.entries(BY_STATE).flatMap(([state, names]) => names.map((n) => ({ key: norm(n), state })));
  return TABLE;
}

/** States of the installations named in text (whole-word, case-insensitive). */
export function installationStates(text: string): Set<string> {
  const t = norm(text);
  const out = new Set<string>();
  for (const { key, state } of table()) if (t.includes(key)) out.add(state);
  return out;
}

export const INSTALLATION_STATES: Readonly<Record<string, readonly string[]>> = BY_STATE;
