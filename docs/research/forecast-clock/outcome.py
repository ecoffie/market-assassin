#!/usr/bin/env python3
"""Study 4 outcome: did the agency keep its own forecast quarter, or keep the incumbent working past it?

Input: sample.csv, Query 1 of forecast-sample.sql (run read-only by Eric), columns publisher, contract_number,
fiscal_year, anticipated_quarter, planned_quarter_end, forecast_first_seen.
For each contract number it finds the award on the public USAspending API (search/spending_by_award, award_ids), then
downloads the full transaction history (POST download/contract/, the same method as
docs/research/gao-protest-time/end_dates.py), cached in ./cache-tx (not committed), and applies the rule in plan.md.

  python3 outcome.py            # writes outcome.csv and prints the headline
A number with several USAspending awards (same PIID at different agencies) is 'ambiguous' and not decided; a failed
download is 'unknown'. Unknown is never zero.
"""
import csv, datetime as dt, io, math, os, re, time, zipfile
from collections import Counter
import requests

HERE = os.path.dirname(os.path.abspath(__file__))
API = 'https://api.usaspending.gov/api/v2/'
CACHE = os.path.join(HERE, 'cache-tx'); os.makedirs(CACHE, exist_ok=True)
GROUPS = [['A', 'B', 'C', 'D'], ['IDV_A', 'IDV_B', 'IDV_B_A', 'IDV_B_B', 'IDV_B_C', 'IDV_C', 'IDV_D', 'IDV_E']]


def d(s):
    return dt.date.fromisoformat(s[:10]) if s and len(s) >= 10 else None


def find_awards(number):
    hits = []
    for g in GROUPS:
        r = requests.post(API + 'search/spending_by_award/', timeout=60, json={
            'filters': {'award_ids': [number], 'award_type_codes': g},
            'fields': ['Award ID', 'generated_internal_id'], 'limit': 10})
        r.raise_for_status()
        hits += [a['generated_internal_id'] for a in r.json().get('results', [])
                 if ''.join(ch for ch in a['Award ID'].upper() if ch.isalnum()) == number]
        time.sleep(0.3)
    return hits


def history(number, gid):
    """Full transaction history, or None if the download fails (the case is then 'unknown', never dropped)."""
    try:
        return _history(number, gid)
    except (requests.RequestException, ValueError, KeyError, zipfile.BadZipFile, OSError):
        return None


def tx_order(x):
    """Transaction order: action date, then modification number compared number-aware ('9' before '10', 'P00009' before
    'P00010'; the digits are compared as numbers, the letters as text), then end date, so rows tied on both still sort the
    same way every run. The end date in force is the last row in this order, so the order must not depend on the file."""
    m = (x.get('modification_number') or '').strip()
    return (x['action_date'], [(0, int(t), '') if t.isdigit() else (1, 0, t) for t in re.split(r'(\d+)', m) if t],
            x.get('period_of_performance_current_end_date') or '')


def _history(number, gid):
    fp = os.path.join(CACHE, number + '.csv')
    if not os.path.exists(fp):
        job = requests.post(API + 'download/contract/', json={'award_id': gid, 'file_format': 'csv'}, timeout=90).json()
        t0 = time.time()
        while True:
            s = requests.get(job['status_url'], timeout=60).json()
            if s.get('status') == 'finished':
                break
            if s.get('status') == 'failed' or time.time() - t0 > 3600:
                return None
            time.sleep(20)
        z = zipfile.ZipFile(io.BytesIO(requests.get(job['file_url'], timeout=300).content))
        name = [n for n in z.namelist() if 'TransactionHistory' in n]
        if not name:
            return None
        open(fp, 'wb').write(z.read(name[0]))
    rows = [x for x in csv.DictReader(open(fp, encoding='utf-8-sig')) if d(x.get('action_date'))]  # a row with no action date cannot be placed in time
    return sorted(rows, key=tx_order)


def end_in_force(tx, on):
    """The end date in force on a date: the last non-empty end date recorded, in transaction order (tx is sorted by
    action date, then modification number), on or before that date. Not the largest: a modification can shorten or
    correct an earlier end date, and then the earlier, later date is no longer in force. A row whose end is earlier than
    its own action date is skipped: a modification cannot set an end in the past, so such a row restates an old date
    (closeouts, admin changes) or is a recording error (53 of 1,779 rows in the GAO study's histories)."""
    ends = [d(x['period_of_performance_current_end_date']) for x in tx
            if d(x['action_date']) <= on and d(x['period_of_performance_current_end_date'])
            and d(x['period_of_performance_current_end_date']) >= d(x['action_date'])]
    return ends[-1] if ends else None


def judge(tx, q):
    """plan.md rule. q = planned quarter end."""
    e0 = end_in_force(tx, q)
    if e0 is None:
        return 'unknown', {}
    later = None
    for x in tx:
        a, e = d(x['action_date']), d(x['period_of_performance_current_end_date'])
        if a > q and e and e > e0 and e > q + dt.timedelta(days=30):
            later = (x, a, e); break
    if (e0 - q).days > 90:
        return 'already_running_past_plan', {'end_on_plan': str(e0)}
    if later:
        x, a, e = later
        return 'kept_past_plan', {'end_on_plan': str(e0), 'move_mod': x['modification_number'], 'move_date': str(a),
                                  'new_end': str(e), 'months_past_plan': round((e - q).days / 30.44, 1),
                                  'move_is_option': 'yes' if (x.get('action_type_code') or '').strip() == 'G' else 'no'}
    if (q - e0).days > 90:
        return 'ended_before_plan', {'end_on_plan': str(e0)}
    return 'ran_to_plan', {'end_on_plan': str(e0)}


def wilson(k, n, z=1.96):
    if n == 0:
        return None
    p = k / n; den = 1 + z * z / n
    c = (p + z * z / (2 * n)) / den; h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den
    return round(100 * (c - h), 1), round(100 * (c + h), 1)


def main():
    rows = list(csv.DictReader(open(os.path.join(HERE, 'sample.csv'))))
    out = []
    for r in rows:
        num, q = r['contract_number'], d(r['planned_quarter_end'])
        rec = dict(r)
        try:
            gids = find_awards(num)
        except Exception as ex:
            rec.update(outcome='unknown', note='award search failed: ' + str(ex)[:80]); out.append(rec); continue
        if not gids:
            rec.update(outcome='not_found')
        elif len(gids) > 1:
            rec.update(outcome='ambiguous', note=' '.join(gids)[:200])
        else:
            tx = history(num, gids[0])
            if tx is None:
                rec.update(outcome='unknown', note='history download failed')
            else:
                v, extra = judge(tx, q)
                rec.update(outcome=v, award=gids[0], n_modifications=len(tx), **extra)
        out.append(rec)
        print(num, rec['outcome'], flush=True)
    cols = list(rows[0].keys()) + ['outcome', 'award', 'n_modifications', 'end_on_plan', 'move_mod', 'move_date',
                                   'new_end', 'months_past_plan', 'move_is_option', 'note']
    with open(os.path.join(HERE, 'outcome.csv'), 'w', newline='') as fh:
        w = csv.DictWriter(fh, fieldnames=cols, extrasaction='ignore'); w.writeheader(); w.writerows(out)
    print(Counter(x['outcome'] for x in out))
    for pub in sorted({x['publisher'] for x in out}) + ['ALL']:
        s = [x for x in out if pub == 'ALL' or x['publisher'] == pub]
        live = [x for x in s if x['outcome'] in ('ran_to_plan', 'kept_past_plan')]
        k = sum(1 for x in live if x['outcome'] == 'kept_past_plan')
        print(pub, f'kept_past_plan {k}/{len(live)}', wilson(k, len(live)),
              '(counts only: under 100 live)' if pub == 'ALL' and len(live) < 100 else '')


if __name__ == '__main__':
    main()
