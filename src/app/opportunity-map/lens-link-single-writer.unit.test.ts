/**
 * ONE WRITER for a Today's Lens link (a customer report, 2026-10-25).
 *
 * The lens link now carries ?strategy=…&naics=… (todays-lens-link.ts). Two map handlers read those
 * params: the scope-link IIFE (naics/agency/…) and the standalone ?strategy= IIFE. If both wrote the
 * filters, the scope restore's FILT reset could drop the strands after the strategy handler applied
 * them — the same two-writer race that once took the map 5,416 → 0. These tests EXECUTE the real
 * handler source extracted from route.ts (cooked from the TS template literal) against a fake DOM and
 * count which handler writes:
 *   · lens link with a scope  → __applySavedSearch exactly once, carrying naics AND strategy
 *                               (opts.strategy); __applyStrategyBoxes NEVER.
 *   · strategy-only link      → unchanged legacy path: __applyStrategyBoxes once, no scope restore.
 *   · naics-only / ?opp= link → the strategy handler does nothing.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { todaysLensMapPath } from '@/lib/dashboard/todays-lens-link';

const MAP = readFileSync(join(__dirname, 'route.ts'), 'utf8');
const cook = (s: string) => s.replace(/\\\\/g, '\\');

function slice(startMarker: string, endMarker: string, from = 0): string {
  const a = MAP.indexOf(startMarker, from);
  expect(a, `missing start: ${startMarker.slice(0, 60)}`).toBeGreaterThan(-1);
  const b = MAP.indexOf(endMarker, a);
  expect(b, `missing end: ${endMarker.slice(0, 60)}`).toBeGreaterThan(a);
  return cook(MAP.slice(a, b + endMarker.length));
}

const PREDICATE = slice('window.__scopeLinkPresent=function(){', '  };\n');
const SCOPE_IIFE = slice("  (function(){ try{\n    function P(k){ var m=(location.search||'')", "  }catch(e){} })();\n");
const STRATEGY_IIFE = slice(
  "  (function(){ try{\n    var m=(location.search||'').match(/[?&]strategy=([^&]+)/); if(!m)return;",
  "    })();\n  }catch(e){} })();\n",
);

const RESOLVER = slice('window.__resolveAgencyParam=function(raw){', '  };\n');
const AGENCY_KEY = slice('window.__agencyKey=function(v){', '  };\n');
const AGENCY_PILL = slice(
  "  (function(){\n    var btn=document.getElementById('agencyBtn')",
  '    ensureInit(); setLabel();\n  })();\n',
);

// The REAL preset table the page ships (window.__AGENCY_PRESETS = JSON.stringify(AGENCY_PRESETS)), parsed
// out of route.ts — never a hand-copied or empty stand-in, so a preset change is exercised here too.
const PRESETS_SRC = /const AGENCY_PRESETS[^=]*=\s*(\[[\s\S]*?\n\]);/.exec(MAP);
const AGENCY_PRESETS: { name: string; match: string }[] = new Function(`return ${PRESETS_SRC![1]};`)();

const STRANDS = ['repeat_buyer', 'sb_friendly', 'sources_sought', 'closes_soon', 'set_aside'];
const LABELS: Record<string, string> = {
  repeat_buyer: 'Repeat Buyer', sb_friendly: 'SB-Friendly', sources_sought: 'Shapeable', closes_soon: 'Close This Week', set_aside: 'Set-Aside',
};

type El = { id?: string; style: Record<string, string>; textContent: string; children: El[]; attrs: Record<string, string>;
  appendChild(c: El): El; setAttribute(k: string, v: string): void; remove(): void; onclick?: () => void };

function run(search: string, env: { totals?: Record<string, unknown>; lensFilters?: { strategy: string; naics: string; agency?: string; horizons?: string } } = {}) {
  const boxes = STRANDS.map((v) => ({ value: v, checked: false, parentNode: { textContent: LABELS[v] } }));
  const byId: Record<string, El> = {};
  const mk = (): El => {
    const el: El = { style: {}, textContent: '', children: [], attrs: {},
      appendChild(c) { this.children.push(c); if (c.id) byId[c.id] = c; return c; },
      setAttribute(k, v) { this.attrs[k] = v; },
      remove() { if (this.id) delete byId[this.id]; } };
    return new Proxy(el, { set(t, k, v) { (t as unknown as Record<string | symbol, unknown>)[k] = v; if (k === 'id') byId[v as string] = t; return true; } });
  };
  const body = mk();
  const document = {
    querySelectorAll(sel: string) {
      if (sel === '.mf-strategy') return boxes;
      if (sel === '.mf-strategy:checked') return boxes.filter((b) => b.checked);
      return [];
    },
    querySelector(sel: string) {
      const m = sel.match(/^\.mf-strategy\[value="([^"]+)"\]$/);
      if (m) return boxes.find((b) => b.value === m[1]) || null;
      return null;                       // .mapwrap absent → body
    },
    getElementById: (id: string) => byId[id] || null,
    createElement: () => mk(),
    body,
  };
  type Ss = { mode: string; filters: Record<string, unknown> };
  const calls = { applySaved: [] as { ss: Ss; opts: Record<string, unknown> | undefined }[], applyBoxes: 0 };
  const timers: (() => void)[] = [];
  const win: Record<string, unknown> = {
    __mapMode: 'open',
    __AGENCY_PRESETS: AGENCY_PRESETS,
    __isolateHorizon: () => {},
    __applySavedSearch: (ss: Ss, opts?: Record<string, unknown>) => {
      calls.applySaved.push({ ss, opts });
      // Mirrors the real restorer: strands are applied ONLY when the caller asks (opts.strategy/savedSearch).
      if (opts && (opts.strategy || opts.savedSearch) && ss.filters.strategy) {
        const want = String(ss.filters.strategy).split(',');
        boxes.forEach((b) => { b.checked = want.includes(b.value); });
      }
    },
    __applyStrategyBoxes: () => { calls.applyBoxes++; return boxes.filter((b) => b.checked).map((b) => b.value); },
    __mapMatchTotals: env.totals,
    // The REAL getter normalizes agency to a sorted set; mirror that so a mocked value is a FILT.agency string.
    __lensFilters: () => (env.lensFilters ? { ...env.lensFilters, agency: (win.__agencyKey as (v: unknown) => string)(env.lensFilters.agency) } : null),
  };
  const location = { search };
  const setTimeout = (fn: () => void) => { timers.push(fn); return 0; };
  const fn = new Function('window', 'document', 'location', 'setTimeout',
    PREDICATE + '\n' + RESOLVER + '\n' + AGENCY_KEY + '\n' + SCOPE_IIFE + '\n' + STRATEGY_IIFE);
  fn(win, document, location, setTimeout);
  // Drain the polling retries (bounded: the pill's 1s "now" ticker re-arms forever by design).
  for (let i = 0; i < 60 && timers.length; i++) timers.shift()!();
  const pill = byId.todaysLensPill as El | undefined;
  const pillText = (el?: El): string => (el ? el.textContent + el.children.map(pillText).join(' ') : '');
  return { calls, boxes, pill, pillText: pillText(pill), counts: byId.todaysLensCounts?.textContent ?? null };
}

const LENS_LINK = '?strategy=repeat_buyer%2Csb_friendly%2Csources_sought&naics=236220%2C541330&lens_n=13&lens_on=2026-10-21&src=alert';

describe('lens link WITH a scope — exactly one writer', () => {
  it('the scope restore applies naics AND strategy in ONE call; the strategy handler never writes', () => {
    const r = run(LENS_LINK);
    expect(r.calls.applySaved).toHaveLength(1);
    expect(r.calls.applySaved[0].ss.filters.naics).toBe('236220,541330');
    expect(r.calls.applySaved[0].ss.filters.strategy).toBe('repeat_buyer,sb_friendly,sources_sought');
    expect(r.calls.applySaved[0].opts).toEqual({ strategy: true });
    expect(r.calls.applyBoxes).toBe(0);
    expect(r.boxes.filter((b) => b.checked).map((b) => b.value)).toEqual(['repeat_buyer', 'sb_friendly', 'sources_sought']);
  });

  it('the pill still names the lens (drawn from the boxes the scope restore checked)', () => {
    const r = run(LENS_LINK);
    expect(r.pill).toBeTruthy();
    expect(r.pillText).toContain('Today’s Lens: Repeat Buyer · SB-Friendly · Shapeable');
  });

  it('then vs now: the alert\'s count is labelled with its send date; the live total is labelled "now"', () => {
    const r = run(LENS_LINK, {
      totals: { settled: true, total: 10, unmapped: 2, totalKnown: true, anyFailed: false },
      lensFilters: { strategy: 'repeat_buyer,sb_friendly,sources_sought', naics: '236220,541330', horizons: 'open' },
    });
    // 10 on the map + 2 with no map location = 12 in the market — the population the lens counted.
    expect(r.counts).toBe('13 recommended when your alert was sent (Oct 21) · 12 match now');
  });

  it('unmapped unknown → "at least", never a number that silently drops the unmapped matches', () => {
    const r = run(LENS_LINK, {
      totals: { settled: true, total: 10, unmapped: null, totalKnown: true },
      lensFilters: { strategy: 'repeat_buyer,sb_friendly,sources_sought', naics: '236220,541330', horizons: 'open' },
    });
    expect(r.counts).toBe('13 recommended when your alert was sent (Oct 21) · at least 10 match now');
  });

  it('while the map is still counting, it says so — never a 0 or a stale number', () => {
    const r = run(LENS_LINK, {
      totals: { settled: false, total: 0, totalKnown: true },
      lensFilters: { strategy: 'repeat_buyer,sb_friendly,sources_sought', naics: '236220,541330', horizons: 'open' },
    });
    expect(r.counts).toBe('13 recommended when your alert was sent (Oct 21) · counting now…');
  });

  it('an unknown total is "unavailable", not 0', () => {
    const r = run(LENS_LINK, {
      totals: { settled: true, total: 0, totalKnown: false },
      lensFilters: { strategy: 'repeat_buyer,sb_friendly,sources_sought', naics: '236220,541330', horizons: 'open' },
    });
    expect(r.counts).toContain('current count unavailable');
    expect(r.counts).not.toContain('0 match now');
  });

  it('once the reader changes the filters, the "now" number is withdrawn (it would describe another set)', () => {
    const r = run(LENS_LINK, {
      totals: { settled: true, total: 400, totalKnown: true },
      lensFilters: { strategy: 'repeat_buyer', naics: '236220,541330', horizons: 'open' },
    });
    expect(r.counts).toBe('13 recommended when your alert was sent (Oct 21)');
  });

  it('a painted round that also loaded Recompete/Forecast withdraws the "now" number (different population)', () => {
    const r = run(LENS_LINK, {
      totals: { settled: true, total: 900, unmapped: 0, totalKnown: true },
      lensFilters: { strategy: 'repeat_buyer,sb_friendly,sources_sought', naics: '236220,541330', horizons: 'forecast,open' },
    });
    expect(r.counts).toBe('13 recommended when your alert was sent (Oct 21)');
  });

  it('NAICS compare as a SET: a link whose codes are in another order still shows "now"', () => {
    const r = run('?strategy=repeat_buyer%2Csb_friendly%2Csources_sought&naics=541330%2C236220&lens_n=13&lens_on=2026-10-21&src=alert', {
      totals: { settled: true, total: 10, unmapped: 2, totalKnown: true },
      lensFilters: { strategy: 'repeat_buyer,sb_friendly,sources_sought', naics: '236220,541330', horizons: 'open' },
    });
    expect(r.counts).toBe('13 recommended when your alert was sent (Oct 21) · 12 match now');
  });

  it('in-app hero link (src=todays_intel) says where the count came from, with no send date', () => {
    const r = run('?strategy=repeat_buyer%2Csb_friendly&naics=541512&lens_n=7&src=todays_intel', {
      totals: { settled: true, total: 7, unmapped: 0, totalKnown: true },
      lensFilters: { strategy: 'repeat_buyer,sb_friendly', naics: '541512', horizons: 'open' },
    });
    expect(r.counts).toBe('7 recommended in Today’s Intel · 7 match now');
  });

  it('never claims the historical set: no "the alert\'s 13" / "these 13" wording', () => {
    const r = run(LENS_LINK, { totals: { settled: true, total: 12, totalKnown: true },
      lensFilters: { strategy: 'repeat_buyer,sb_friendly,sources_sought', naics: '236220,541330', horizons: 'open' } });
    expect(r.counts).not.toMatch(/these 13|the 13|alert.s 13/i);
  });
});

describe('legacy and unrelated links are unchanged', () => {
  it('strategy-only link (emails sent before this fix): the strategy handler applies, no scope restore', () => {
    const r = run('?strategy=repeat_buyer%2Csb_friendly&src=alert');
    expect(r.calls.applySaved).toHaveLength(0);
    expect(r.calls.applyBoxes).toBe(1);
    expect(r.pill).toBeTruthy();
    expect(r.counts).toBeNull();                 // no lens_n → no then/now line
  });

  it('naics-only scope link: one scope restore, no strategy, strategy handler idle', () => {
    const r = run('?naics=541512');
    expect(r.calls.applySaved).toHaveLength(1);
    expect(r.calls.applySaved[0].opts).toBeUndefined();
    expect(r.calls.applySaved[0].ss.filters.strategy).toBeUndefined();
    expect(r.calls.applyBoxes).toBe(0);
    expect(r.pill).toBeUndefined();
  });

  it('?opp= record link: neither handler writes anything', () => {
    const r = run('?opp=51ef97706881437ca7bef12a9760fca2');
    expect(r.calls.applySaved).toHaveLength(0);
    expect(r.calls.applyBoxes).toBe(0);
    expect(r.pill).toBeUndefined();
  });

  it('junk strands with a scope: the scope still applies, no fabricated lens pill', () => {
    const r = run('?strategy=not_a_strand&naics=541512&lens_n=4&src=alert');
    expect(r.calls.applySaved).toHaveLength(1);
    expect(r.calls.applyBoxes).toBe(0);
    expect(r.pill).toBeUndefined();
  });
});

describe('window.__lensFilters (the REAL getter, executed)', () => {
  const GETTER = slice('window.__lensFilters=function(){', '  };\n');
  const call = (FILT: Record<string, unknown>, roundEnabled?: string[]) => {
    const win: Record<string, unknown> = { __roundEnabled: roundEnabled };
    new Function('window', 'FILT', AGENCY_KEY + '\n' + GETTER)(win, FILT);
    return (win.__lensFilters as () => { strategy: string; naics: string; agency: string; horizons: string })();
  };
  it('NAICS is a sorted, trimmed set; strands are sorted', () => {
    const lf = call({ strategy: ['sb_friendly', 'repeat_buyer'], naics: '541330, 236220,' }, ['open']);
    expect(lf).toEqual({ strategy: 'repeat_buyer,sb_friendly', naics: '236220,541330', agency: '', horizons: 'open' });
  });
  it('agency is a normalized SORTED SET: case-insensitive, deduped, order-independent', () => {
    const a = call({ strategy: [], naics: '', agency: 'NASA|DEFENSE| defense |' }, ['open']).agency;
    const b = call({ strategy: [], naics: '', agency: 'DEFENSE|NASA' }, ['open']).agency;
    expect(a).toBe('defense|nasa');
    expect(b).toBe(a);
    expect(call({ strategy: [], naics: '' }, ['open']).agency).toBe('');
  });
  it('horizons = the painted round\'s enabled set, sorted; none painted yet → empty (never "open")', () => {
    expect(call({ strategy: [], naics: '' }, ['open', 'forecast']).horizons).toBe('forecast,open');
    expect(call({ strategy: [], naics: '' }).horizons).toBe('');
  });
});

describe('source guards on the real restorer', () => {
  const restorer = MAP.slice(MAP.indexOf('window.__applySavedSearch=function(ss,opts){'), MAP.indexOf('return {unsupported:_unsupported};'));
  it('opts.strategy (not only savedSearch) applies the strands', () => {
    expect(restorer).toMatch(/var _withStrategy=_asSaved\|\|!!\(opts&&opts\.strategy\);/);
    expect(restorer).toMatch(/if\(_withStrategy\)\{\s*var _strat=/);
  });
  it('opts.strategy does NOT turn on the saved-search-only behaviours (horizons default, national view)', () => {
    expect(restorer).toMatch(/if\(!_hz&&_asSaved&&wantMode==='open'\)/);
    expect(restorer).toMatch(/else if\(_asSaved&&typeof window\.__mapNationalView==='function'\)/);
  });
  it('the scope handler passes the strands through that one restore', () => {
    expect(MAP).toContain("if(strategy){ f.strategy=strategy; window.__applySavedSearch({ mode:_mode, filters:f },{ strategy:true }); }");
  });
});

// ── Agency boundary on a lens link (Independent Review B, PR #3615) ─────────────────────────────────
// The lens now links to the customer's confirmed agencies in SAM's own spelling. A single SUB-agency
// carries no "|", and the scope handler used to resolve it by SUBSTRING against the presets, so
// "TRANSPORTATION SECURITY ADMINISTRATION" became the whole of DOT and "DEFENSE LOGISTICS AGENCY" all of DoD.
// These run the REAL handler against the REAL AGENCY_PRESETS, from the link the REAL builder emits.
const lensLink = (agencies: string[]) => {
  const path = todaysLensMapPath(
    { lensStrategy: 'repeat_buyer,sb_friendly,sources_sought', lensNaics: ['493110'], lensAgencies: agencies, lensCount: 3 },
    { src: 'alert', sentOn: '2026-12-21' },
  );
  return path.slice(path.indexOf('?'));
};
const appliedAgency = (agencies: string[]) => {
  const r = run(lensLink(agencies));
  expect(r.calls.applySaved).toHaveLength(1);
  return r.calls.applySaved[0].ss.filters.agency;
};

describe('the real AGENCY_PRESETS table is what these tests run against', () => {
  it('is parsed out of route.ts and non-empty (never the [] stand-in)', () => {
    expect(AGENCY_PRESETS.length).toBeGreaterThanOrEqual(10);
    expect(AGENCY_PRESETS).toContainEqual({ name: 'Department of Defense', match: 'DEFENSE' });
    expect(AGENCY_PRESETS).toContainEqual({ name: 'Department of Transportation', match: 'TRANSPORTATION' });
  });
});

describe('a single-agency lens link keeps the agency the customer confirmed', () => {
  // Every one of these embeds a preset needle (DEFENSE, TRANSPORTATION, LABOR, ENERGY, JUSTICE) as a substring.
  it.each([
    'DEFENSE LOGISTICS AGENCY',
    'TRANSPORTATION SECURITY ADMINISTRATION',
    'DEFENSE INFORMATION SYSTEMS AGENCY (DISA)',
    'DEFENSE HEALTH AGENCY (DHA)',
    'BUREAU OF LABOR STATISTICS',
    'FEDERAL ENERGY REGULATORY COMMISSION',
    'OFFICE OF JUSTICE PROGRAMS',
  ])('%s reaches FILT.agency intact — not its parent department', (name) => {
    expect(appliedAgency([name])).toBe(name);
  });

  it('a sub-agency with a comma (SAM spelling) stays whole', () => {
    expect(appliedAgency(['COMMERCE, DEPARTMENT OF'])).toBe('COMMERCE, DEPARTMENT OF');
  });

  it('exact department spellings pass through verbatim, not through a preset guess', () => {
    expect(appliedAgency(['DEPT OF DEFENSE'])).toBe('DEPT OF DEFENSE');
    expect(appliedAgency(['VETERANS AFFAIRS, DEPARTMENT OF'])).toBe('VETERANS AFFAIRS, DEPARTMENT OF');
  });

  it('an EXACT preset name or match still resolves to the match needle (hub links keep working)', () => {
    expect(appliedAgency(['Department of Defense'])).toBe('DEFENSE');
    expect(appliedAgency(['department of transportation'])).toBe('TRANSPORTATION');
    expect(appliedAgency(['DEFENSE'])).toBe('DEFENSE');
  });

  it('a set mixing a department and sub-agencies resolves per entry, keeps every one, drops none', () => {
    expect(appliedAgency(['DEFENSE LOGISTICS AGENCY', 'Department of Energy', 'TRANSPORTATION SECURITY ADMINISTRATION']))
      .toBe('DEFENSE LOGISTICS AGENCY|ENERGY|TRANSPORTATION SECURITY ADMINISTRATION');
  });

  it('single and multi go through ONE resolver (no second, looser code path)', () => {
    const scope = SCOPE_IIFE;
    expect(scope).toContain('window.__resolveAgencyParam(agency)');
    expect(scope).not.toMatch(/indexOf\(mt2/);
    expect(scope).not.toContain('toUpperCase().indexOf');
  });

  it('no agency on the link → no agency filter is invented', () => {
    const r = run(LENS_LINK);
    expect(r.calls.applySaved[0].ss.filters.agency).toBeUndefined();
  });
});

describe('the pill withdraws "N match now" when the Agency filter no longer matches the link', () => {
  const AG = ['DEFENSE LOGISTICS AGENCY', 'General Services Administration'];
  const link = lensLink(AG);
  const totals = { settled: true, total: 3, unmapped: 0, totalKnown: true };
  const lf = (agency: string) => ({ strategy: 'repeat_buyer,sb_friendly,sources_sought', naics: '493110', agency, horizons: 'open' });
  const THEN = '3 recommended when your alert was sent (Dec 21)';

  // FILT.agency holds the RESOLVED needles: the exact preset name "General Services Administration" is the
  // needle GENERAL SERVICES; the sub-agency DLA is itself.
  it('the map still shows the link\'s agencies (any order, any case) → "now" is shown', () => {
    expect(run(link, { totals, lensFilters: lf('DEFENSE LOGISTICS AGENCY|GENERAL SERVICES') }).counts).toBe(`${THEN} · 3 match now`);
    expect(run(link, { totals, lensFilters: lf('general services|defense logistics agency') }).counts).toBe(`${THEN} · 3 match now`);
  });

  it('the reader CLEARED the Agency filter → "now" is withdrawn (it would count the whole market)', () => {
    expect(run(link, { totals, lensFilters: lf('') }).counts).toBe(THEN);
  });

  it('the reader CHANGED the Agency filter (another agency, a preset, or one dropped) → withdrawn', () => {
    expect(run(link, { totals, lensFilters: lf('NASA') }).counts).toBe(THEN);
    expect(run(link, { totals, lensFilters: lf('DEFENSE|GENERAL SERVICES') }).counts).toBe(THEN);
    expect(run(link, { totals, lensFilters: lf('DEFENSE LOGISTICS AGENCY') }).counts).toBe(THEN);
  });

  it('an agency added to a link that had none → withdrawn (a narrower population than the lens counted)', () => {
    const r = run(LENS_LINK, { totals: { settled: true, total: 10, unmapped: 2, totalKnown: true },
      lensFilters: { strategy: 'repeat_buyer,sb_friendly,sources_sought', naics: '236220,541330', agency: 'defense', horizons: 'open' } });
    expect(r.counts).toBe('13 recommended when your alert was sent (Oct 21)');
  });

  it('a preset needle on the link compares as the resolved needle ("Department of Defense" ≡ DEFENSE)', () => {
    const l = lensLink(['Department of Defense']);
    expect(run(l, { totals, lensFilters: lf('DEFENSE') }).counts).toBe(`${THEN} · 3 match now`);
    expect(run(l, { totals, lensFilters: lf('') }).counts).toBe(THEN);
  });
});

describe('the Agency pill names every agency the link applied (the real pill code, executed)', () => {
  type Cls = Set<string>;
  function pill(val: string) {
    const mkEl = () => {
      const cls: Cls = new Set();
      return { hidden: true, title: '', textContent: '', cls, style: { setProperty() {} }, children: [] as unknown[],
        classList: { toggle(c: string, on?: boolean) { if (on === undefined ? !cls.has(c) : on) cls.add(c); else cls.delete(c); }, add: (c: string) => cls.add(c), remove: (c: string) => cls.delete(c) },
        setAttribute() {}, appendChild() {}, querySelector: () => null, closest: () => null, innerHTML: '' };
    };
    const els: Record<string, ReturnType<typeof mkEl>> = {};
    const document = { getElementById: (id: string) => (els[id] ||= mkEl()), addEventListener() {}, createElement: () => mkEl() };
    const win: Record<string, unknown> = { __AGENCY_PRESETS: AGENCY_PRESETS };
    const FILT: Record<string, unknown> = { agency: '' };
    new Function('window', 'document', 'FILT', AGENCY_PILL)(win, document, FILT);
    (win.__agSetFromVal as (v: string) => void)(val);
    return { label: els.agencyLabel.textContent, title: els.agencyBtn.title, on: els.agencyBtn.cls.has('hasfilt'), win };
  }

  it('GSA (a preset) + NOAA (not a preset) is "Agency · 2", never just "General Services Administration"', () => {
    const p = pill('GENERAL SERVICES|NATIONAL OCEANIC AND ATMOSPHERIC ADMINISTRATION');
    expect(p.label).toBe('Agency · 2');
    expect(p.title).toBe('Agency: General Services Administration, NATIONAL OCEANIC AND ATMOSPHERIC ADMINISTRATION');
    expect(p.on).toBe(true);
  });

  it('a lone non-preset agency is named (clipped), not shown as an unfiltered "Agency"', () => {
    const p = pill('TRANSPORTATION SECURITY ADMINISTRATION');
    expect(p.label).toBe('TRANSPORTATION SECURITY ADMIN…');
    expect(p.on).toBe(true);
  });

  it('a lone preset keeps its display name; several presets keep the count', () => {
    expect(pill('DEFENSE').label).toBe('Department of Defense');
    expect(pill('DEFENSE|ENERGY').label).toBe('Agency · 2');
  });

  it('empty value → plain "Agency", filter off', () => {
    const p = pill('');
    expect(p.label).toBe('Agency');
    expect(p.on).toBe(false);
  });
});
