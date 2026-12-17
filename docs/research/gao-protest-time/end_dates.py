#!/usr/bin/env python3
"""Study #5 step 2: decide 'did the incumbent contract run past its end date after the protest?' from the end date
recorded on every modification.

Reads cases.csv (written by run.py). For each case with a complete contract number (9+ characters), it asks the public
USAspending API for the award's full transaction history (POST download/contract/, one zip per award, cached in
./cache-tx, not committed) and reads period_of_performance_current_end_date on every modification.

Rule (fixed before the 20 undecided cases were read; one case, B-422616, was looked at first):
  end_before = latest current end date on any modification dated before the estimated filing date
  not_live   = end_before is before the filing date (the contract had already ended)
  first move = the first modification dated on or after the filing date, within 365 days, that sets a later end date
  verdict    = option     if that modification's FPDS action type is G (exercise an option)
               extension  if it is any other action type (supplemental agreement, additional work, funding, ...)
               no         if there is no such modification
  The same rule is also run with the filing date moved 30 days earlier (filing dates are estimates).
The first pass of this script counted every later end date, including routine option years and close-out changes;
the study already excluded option exercises from 'extended', so option exercises are reported separately here.

  python3 end_dates.py
Writes end_dates.csv next to this file. Unknown is never zero: a failed download leaves the case 'unknown'.
"""
import csv, datetime as dt, io, json, os, re, time, zipfile
import requests

HERE = os.path.dirname(os.path.abspath(__file__))
API = 'https://api.usaspending.gov/api/v2/'
CACHE = os.path.join(HERE, 'cache-tx'); os.makedirs(CACHE, exist_ok=True)


def d(s):
    return dt.date.fromisoformat(s[:10]) if s and len(s) >= 10 else None


def toks(s):
    stop = {'inc', 'llc', 'corp', 'corporation', 'company', 'co', 'the', 'ltd', 'lp', 'llp', 'dba', 'of', 'and'}
    return {w for w in re.findall(r'[a-z0-9]+', (s or '').lower()) if w not in stop and len(w) > 1}


def history(piid, gid):
    """Full transaction history, or None if the download fails (the case is then 'unknown', never dropped)."""
    try:
        return _history(piid, gid)
    except (requests.RequestException, ValueError, KeyError, zipfile.BadZipFile, OSError):
        return None


def tx_order(x):
    """Transaction order: action date, then modification number compared number-aware ('9' before '10', 'P00009' before
    'P00010'; the digits are compared as numbers, the letters as text), then end date, so rows tied on both still sort the
    same way every run. The end date in force is the last row in this order, so the order must not depend on the file."""
    m = (x.get('modification_number') or '').strip()
    return (x['action_date'], [(0, int(t), '') if t.isdigit() else (1, 0, t) for t in re.split(r'(\d+)', m) if t],
            x.get('period_of_performance_current_end_date') or '')


def _history(piid, gid):
    fp = os.path.join(CACHE, piid + '.csv')
    if not os.path.exists(fp):
        job = requests.post(API + 'download/contract/', json={'award_id': gid, 'file_format': 'csv'}, timeout=90).json()
        t0 = time.time()
        while True:
            s = requests.get(job['status_url'], timeout=60).json()
            if s.get('status') == 'finished':
                break
            if s.get('status') == 'failed' or time.time() - t0 > 1800:
                return None
            time.sleep(15)
        z = zipfile.ZipFile(io.BytesIO(requests.get(job['file_url'], timeout=300).content))
        name = [n for n in z.namelist() if 'TransactionHistory' in n]
        if not name:
            return None
        open(fp, 'wb').write(z.read(name[0]))
    rows = [x for x in csv.DictReader(open(fp, encoding='utf-8-sig')) if d(x.get('action_date'))]  # a row with no action date cannot be placed in time
    return sorted(rows, key=tx_order)


def end_in_force(rows):
    ends = [d(x['period_of_performance_current_end_date']) for x in rows
            if d(x['period_of_performance_current_end_date'])
            and d(x['period_of_performance_current_end_date']) >= d(x['action_date'])]
    return ends[-1] if ends else None


def judge(tx, start):
    before = [x for x in tx if d(x['action_date']) < start]
    # The end date in force at filing is the LAST end recorded before it, in transaction order (tx is sorted by action
    # date, then modification number). Not the largest: a modification can shorten or correct an earlier end. A row whose
    # end is earlier than its own action date is skipped: a modification cannot set an end in the past, so such a row
    # restates an old date (closeouts, admin changes) or is a recording error (53 of 1,779 cached rows, 2026-12-17).
    end0 = end_in_force(before)
    if end0 is None:
        return 'unknown', None, None
    if end0 < start:
        return 'not_live', end0, None
    for x in tx:
        a, e = d(x['action_date']), d(x['period_of_performance_current_end_date'])
        if a >= start and e and e > end0:
            if (a - start).days > 365:
                break
            return ('option' if (x.get('action_type_code') or '').strip() == 'G' else 'extension'), end0, (x, a, e)
    return 'no', end0, None


def main():
    rows = list(csv.DictReader(open(os.path.join(HERE, 'cases.csv'))))
    out = []
    for r in rows:
        if r['confidence'] == 'unresolved' or len(r['piid']) < 9:
            continue
        gid = r['source_urls'].split('/award/')[1].split()[0].strip()
        tx = history(r['piid'], gid)
        f = d(r['filing_date_est'])
        rec = {'b_number': r['b_number'], 'outcome': r['outcome'], 'piid': r['piid'], 'protester': r['protester'],
               'recipient_on_usaspending': r['recipient_on_usaspending'],
               'protester_matches_recipient': 'yes' if toks(r['protester']) & toks(r['recipient_on_usaspending']) else 'no',
               'pilot_extended': r['extended'], 'filing_date_est': str(f)}
        if tx is None:
            rec.update(verdict='unknown', verdict_filing_minus_30d='unknown', note='transaction history download failed')
            out.append(rec); continue
        v, end0, first = judge(tx, f)
        v30, _, _ = judge(tx, f - dt.timedelta(days=30))
        rec.update(verdict=v, verdict_filing_minus_30d=v30, end_before_filing=str(end0) if end0 else '', n_modifications=len(tx))
        if first:
            x, a, e = first
            rec.update(first_move_mod=x['modification_number'], first_move_date=str(a), days_after_filing=(a - f).days,
                       new_end=str(e), months_added=round((e - end0).days / 30.44, 1),
                       action_type=(x.get('action_type_code') or '') + ': ' + (x.get('action_type') or ''),
                       description=(x.get('transaction_description') or '')[:120])
        out.append(rec)
        print(rec['b_number'], rec['verdict'], rec.get('months_added', ''), flush=True)
    cols = ['b_number', 'outcome', 'piid', 'protester', 'recipient_on_usaspending', 'protester_matches_recipient',
            'pilot_extended', 'filing_date_est', 'end_before_filing', 'n_modifications', 'verdict',
            'verdict_filing_minus_30d', 'first_move_mod', 'first_move_date', 'days_after_filing', 'new_end',
            'months_added', 'action_type', 'description', 'note']
    with open(os.path.join(HERE, 'end_dates.csv'), 'w', newline='') as fh:
        w = csv.DictWriter(fh, fieldnames=cols); w.writeheader(); w.writerows(out)


if __name__ == '__main__':
    main()
