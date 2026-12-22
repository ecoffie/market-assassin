#!/usr/bin/env python3
"""Study 4 v2 outcome: applies plan-v2.md exactly. Frozen before the holdout is pulled (plan-v2.md, "Order of work").

  python3 outcome_v2.py original   # sample.csv (v1's 400)  -> outcome_v2_original.csv, outcome_v2_original.json
  python3 outcome_v2.py holdout    # holdout.csv             -> outcome_v2_holdout.csv,  outcome_v2_holdout.json
                                   #   needs outcome_v2_original.csv first (for v1_overlap)

Reuses outcome.py's USAspending award search and per-award download. Downloads are cached in ./cache-tx (or the
directory in S4_CACHE), not committed; award searches are cached in <cache>/lookups.json. Public data only.
Unknown is never zero: placeholder, ambiguous, not_found, lookup_failed, unknown and v1_overlap stay outside every rate.
"""
import csv, datetime as dt, importlib.util, json, math, os, re, statistics, sys, threading, time
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
_spec = importlib.util.spec_from_file_location('outcome_v1', os.path.join(HERE, 'outcome.py'))
v1 = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(v1)
if os.environ.get('S4_CACHE'):
    v1.CACHE = os.environ['S4_CACHE']
d, wilson = v1.d, v1.wilson

DECIDED = ('already_running_past_plan', 'kept_on', 'ran_to_plan', 'ended_then_extended', 'ended_before_plan')
TRIES = 3
PATTERN = re.compile(r'^[A-Z0-9]{4,6}[0-9]{2}[A-Z]')


class LookupFailed(Exception):
    pass


# ---------------------------------------------------------------- finding the award (plan-v2.md, "Finding the award")
_lock = threading.Lock()
_lookups = None


def _lookup_cache():
    global _lookups
    if _lookups is None:
        fp = os.path.join(v1.CACHE, 'lookups.json')
        _lookups = json.load(open(fp)) if os.path.exists(fp) else {}
    return _lookups


def _save_lookups():
    with _lock:
        json.dump(_lookup_cache(), open(os.path.join(v1.CACHE, 'lookups.json'), 'w'), indent=0, sort_keys=True)


def lookup(number, search=None):
    """USAspending award IDs whose normalized Award ID equals number. 3 tries, then LookupFailed."""
    search = search or v1.find_awards
    cache = _lookup_cache()
    if number in cache:
        return cache[number]
    for attempt in range(TRIES):
        try:
            g = search(number)
            with _lock:
                cache[number] = g
            return g
        except Exception:
            time.sleep(5 * (attempt + 1))
    raise LookupFailed(number)


def is_placeholder(n):
    return 'PCARD' in n or 'CREDITCARD' in n or not any(ch.isdigit() for ch in n)


def tail_candidates(n):
    """Tails of 13..18 characters, shortest first, with at least 10 characters before them, matching PATTERN."""
    return [n[-L:] for L in range(13, 19) if len(n) - L >= 10 and PATTERN.match(n[-L:])]


def head_candidates(n):
    """Heads of 13..18 characters, shortest first, with at least 8 characters after them, matching PATTERN."""
    return [n[:L] for L in range(13, 19) if len(n) - L >= 8 and PATTERN.match(n[:L])]


def find(n, search=None):
    """Returns (status, award_id or None, looked-up number or None, step).
    status: found / placeholder / ambiguous / not_found / lookup_failed."""
    if is_placeholder(n):
        return 'placeholder', None, None, ''
    try:
        for step, cands in (('as_given', [n]), ('split_tail', tail_candidates(n)), ('split_head', head_candidates(n))):
            for c in cands:
                g = lookup(c, search)
                if len(g) == 1:
                    return 'found', g[0], c, step
                if len(g) > 1:
                    return 'ambiguous', None, c, step
    except LookupFailed:
        return 'lookup_failed', None, None, ''
    return 'not_found', None, None, ''


_number_locks = {}


def history(number, gid):
    """Transaction history (unsorted rows with an action date), or None after 3 failed tries.
    One download per number at a time: two forecasts can resolve to the same number, and outcome.py writes the cache
    file in place, so a second worker could read it half-written. A history with no rows is not a success (every
    award has at least one transaction): its cache file is removed and the download is tried again."""
    with _lock:
        lk = _number_locks.setdefault(number, threading.Lock())
    with lk:
        for attempt in range(TRIES):
            tx = v1.history(number, gid)
            if tx:
                return tx
            if tx is not None:
                try:
                    os.remove(os.path.join(v1.CACHE, number + '.csv'))
                except OSError:
                    pass
            if attempt < TRIES - 1:  # no wait after the last try
                time.sleep(30)
        return None


# ---------------------------------------------------------------- the end date in force and the outcome
def end_field(tx):
    """('period_of_performance_current_end_date', 'contract') if any row has a PoP end, else the ordering-period end
    and 'vehicle', else (None, 'no_end_date'). Never mixed within one award."""
    if any(d(x.get('period_of_performance_current_end_date')) for x in tx):
        return 'period_of_performance_current_end_date', 'contract'
    if any(d(x.get('ordering_period_end_date')) for x in tx):
        return 'ordering_period_end_date', 'vehicle'
    return None, 'no_end_date'


def order(tx, field):
    """Transaction order: action date, then modification number compared as a number, then the end date in use."""
    def key(x):
        m = (x.get('modification_number') or '').strip()
        return (x['action_date'], [(0, int(t), '') if t.isdigit() else (1, 0, t) for t in re.split(r'(\d+)', m) if t],
                x.get(field) or '')
    return sorted(tx, key=key)


def months(days):
    return round(days / 30.44, 1)


def judge(tx, q):
    """plan-v2.md "Outcomes". Returns (outcome, kind, extra)."""
    field, kind = end_field(tx)
    if field is None:
        return 'unknown', kind, {'note': 'no end date in any row'}
    rows = [(d(x['action_date']), d(x.get(field)), x) for x in order(tx, field)]
    rows = [(a, e, x) for a, e, x in rows if a and e and e >= a]  # a row whose end is before its own action date is skipped
    in_force = [e for a, e, x in rows if a <= q]
    if not in_force:
        return 'unknown', kind, {'note': 'no end date in force on Q (e.g. award started after Q)'}
    E = in_force[-1]
    move = next(((a, e, x) for a, e, x in rows if a > q and e > E and (e - q).days > 30), None)
    extra = {'end_on_plan': str(E), 'months_e_minus_q': months((E - q).days)}
    if move:
        a, e, x = move
        extra.update(move_mod=x.get('modification_number', ''), move_date=str(a), new_end=str(e),
                     months_past_plan=months((e - q).days),
                     move_is_option='yes' if (x.get('action_type_code') or '').strip() == 'G' else 'no')
    gap = (E - q).days
    if gap > 90:
        return 'already_running_past_plan', kind, extra
    if gap < -90:
        return ('ended_then_extended' if move else 'ended_before_plan'), kind, extra
    return ('kept_on' if move else 'ran_to_plan'), kind, extra


def run_one(r):
    rec = dict(r)
    n, q = r['contract_number'], d(r['planned_quarter_end'])
    status, gid, looked, step = find(n)
    rec.update(found_by=step, looked_up=looked or '', award=gid or '')
    if status != 'found':
        rec['outcome'] = status
        return rec
    tx = history(looked, gid)
    if tx is None:
        rec['outcome'] = 'lookup_failed'; rec['note'] = 'history download failed after 3 tries'
        return rec
    v, kind, extra = judge(tx, q)
    rec.update(outcome=v, kind=kind, n_modifications=len(tx), **extra)
    return rec


# ---------------------------------------------------------------- reporting (plan-v2.md, "What is reported")
def tier(n):
    return 'full_sample' if n >= 100 else 'small_sample' if n >= 30 else 'counts_only'


def rate(k, n):
    t = tier(n)
    out = {'k': k, 'n': n, 'tier': t}
    if t != 'counts_only':
        out.update(pct=round(100 * k / n, 1), wilson95=wilson(k, n))
    return out


def median(vals):
    return {'n': len(vals), 'median': round(statistics.median(vals), 1) if len(vals) >= 10 else None}


def tables(recs):
    dec = [x for x in recs if x['outcome'] in DECIDED]
    c = Counter(x['outcome'] for x in dec)
    n = len(dec)
    ended = [x for x in dec if x['outcome'] in ('ended_before_plan', 'ended_then_extended')]
    live = [x for x in dec if x['outcome'] in ('kept_on', 'ran_to_plan')]
    kept = [x for x in live if x['outcome'] == 'kept_on']
    opt = sum(1 for x in kept if x.get('move_is_option') == 'yes')
    return {
        'counts': dict(c),
        'headline1': {
            'decided': n,
            'already_running_past_plan': rate(c['already_running_past_plan'], n),
            'ended_before_or_then_extended': rate(len(ended), n),
            'within_90_days': rate(len(live), n),
            'median_months_q_to_e_already_running': median(
                [float(x['months_e_minus_q']) for x in dec if x['outcome'] == 'already_running_past_plan']),
            'median_months_e_to_q_ended': median([-float(x['months_e_minus_q']) for x in ended]),
        },
        'headline2': {
            'kept_on': rate(len(kept), len(live)),
            'median_months_past_q_kept_on': median([float(x['months_past_plan']) for x in kept]),
            'option_exercise': (rate(opt, len(kept)) if len(kept) >= 30 else {'k': opt, 'n': len(kept), 'tier': 'counts_only'}),
        },
    }


def report(recs, extra_quality=None):
    out = {}
    for kind in ('contract', 'vehicle'):
        s = [x for x in recs if x.get('kind') == kind]
        out[kind] = {'all': tables(s),
                     'by_publisher': {p: tables([x for x in s if x['publisher'] == p])
                                      for p in sorted({x['publisher'] for x in s})}}
    shared = Counter(x['award'] for x in recs if x.get('award') and x['outcome'] != 'v1_overlap')
    out['data_quality'] = {
        'forecasts': len(recs),
        'outcomes': dict(Counter(x['outcome'] for x in recs)),
        'found_by': dict(Counter(x['found_by'] for x in recs if x.get('award'))),  # resolved awards only
        'kind': dict(Counter(x.get('kind') for x in recs if x.get('kind'))),
        'awards_shared_within_sample': sum(1 for v in shared.values() if v > 1),
        **(extra_quality or {}),
    }
    return out


COLS = ['rank', 'publisher', 'contract_number', 'fiscal_year', 'anticipated_quarter', 'planned_quarter_end',
        'forecast_first_seen', 'outcome', 'kind', 'found_by', 'looked_up', 'award', 'n_modifications', 'end_on_plan',
        'months_e_minus_q', 'move_mod', 'move_date', 'new_end', 'months_past_plan', 'move_is_option', 'note']


def process(rows):
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(6) as ex:
        recs = list(ex.map(run_one, rows))
    _save_lookups()
    return recs


def write(name, recs, rep):
    with open(os.path.join(HERE, f'outcome_v2_{name}.csv'), 'w', newline='') as fh:
        w = csv.DictWriter(fh, fieldnames=COLS, extrasaction='ignore'); w.writeheader(); w.writerows(recs)
    json.dump(rep, open(os.path.join(HERE, f'outcome_v2_{name}.json'), 'w'), indent=1, sort_keys=True)
    print(json.dumps(rep['data_quality'], indent=1))
    for kind in ('contract', 'vehicle'):
        print(kind, json.dumps({k: rep[kind]['all'][k] for k in ('headline1', 'headline2')}, indent=1))


def main(which):
    v1_rows = list(csv.DictReader(open(os.path.join(HERE, 'sample.csv'))))
    if which == 'original':
        recs = process(v1_rows)
        write('original', recs, report(recs))
        return
    v1_numbers = {r['contract_number'] for r in v1_rows}
    v1_awards = {r['award'] for r in csv.DictReader(open(os.path.join(HERE, 'outcome_v2_original.csv'))) if r['award']}
    ranked = sorted(csv.DictReader(open(os.path.join(HERE, 'holdout.csv'))), key=lambda r: int(r['rank']))
    exported = {r['contract_number']: int(r['rank']) for r in ranked}
    quality = {'v1_numbers_missing_from_export': sum(1 for x in v1_numbers if x not in exported),
               'v1_numbers_ranked_past_400': sum(1 for x in v1_numbers if exported.get(x, 0) > 400),
               'eligible_numbers_in_export': len(ranked)}
    rows = [r for r in ranked if r['contract_number'] not in v1_numbers][:400]
    recs = process(rows)
    for x in recs:
        if x.get('award') in v1_awards:  # any holdout forecast that resolved to a v1 award, whatever its outcome
            x['note'] = 'award already in v1 (was ' + x['outcome'] + ')'; x['outcome'] = 'v1_overlap'
    quality['v1_overlap'] = sum(1 for x in recs if x['outcome'] == 'v1_overlap')
    write('holdout', recs, report(recs, quality))


if __name__ == '__main__':
    if len(sys.argv) != 2 or sys.argv[1] not in ('original', 'holdout'):
        sys.exit(__doc__)
    main(sys.argv[1])
