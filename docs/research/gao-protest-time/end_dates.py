"""Decide the pilot's "unknown" extension cases from per-modification end dates (step 2 of findings.md "To finish").

Input: cases.csv (from run.py) and, per matched award, USAspending's public per-award download
(POST https://api.usaspending.gov/api/v2/download/contract/ {"award_id": <generated id>}), whose
TransactionHistory CSV carries period_of_performance_current_end_date on every modification.
Pass the directory holding those CSVs, named <b_number with commas>.csv, as argv[1].

Rule (per matched case, filing date = filing_date_est):
  end_before   = current end date on the last transaction dated before the filing date
  raised_by    = modifications dated from the filing date to WINDOW_DAYS later (argv[2], default 365) that move
                 the current end date past end_before; later raises are not attributed to the protest
  long_running = the contract's end date ran more than 2 years past filing: the incumbent lost the follow-on yet
                 kept this contract, so the match may be the wrong contract (or the work was split): flagged
  yes          = a post-filing non-option modification raised the end date (extension, bridge mod, 52.217-8, ...),
                 or run.py already found a bridge-style new award (kept as yes)
  option_only  = only option exercises (action type G) raised it: reported, and NOT counted as an extension,
                 the same definition run.py used
  no           = no post-filing modification raised the end date
  unknown      = no transaction history, no transaction before the filing date (no end_before), or the matched
                 contract had ended more than 6 months before filing (likely the wrong contract)
Writes mod_end_dates.csv (one row per case) and prints the recount.
"""
import csv, os, sys
from datetime import timedelta
from datetime import date
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
dl = sys.argv[1]
WINDOW_DAYS = int(sys.argv[2]) if len(sys.argv) > 2 else 365  # only raises dated within this many days of filing count
rows = list(csv.DictReader(open(os.path.join(HERE, 'cases.csv'))))

def d(s):
    s = (s or '')[:10]
    return date.fromisoformat(s) if s else None

def months(a, b):
    return round((b - a).days / 30.44, 1)

out = []
for x in rows:
    if x['confidence'] != 'medium':
        continue
    f = os.path.join(dl, x['b_number'] + '.csv')
    tx = list(csv.DictReader(open(f))) if os.path.exists(f) and os.path.getsize(f) else []
    filing = d(x['filing_date_est'])
    tx.sort(key=lambda t: (t['action_date'], t['modification_number']))
    before = [t for t in tx if d(t['action_date']) < filing and d(t['period_of_performance_current_end_date'])]
    post = [t for t in tx if filing <= d(t['action_date']) <= filing + timedelta(days=WINDOW_DAYS)]
    later = [t for t in tx if d(t['action_date']) > filing + timedelta(days=WINDOW_DAYS)]
    rec = {'b_number': x['b_number'], 'piid': x['piid'], 'order_under_idv': 'yes' if len(x['piid']) < 9 else 'no',
           'run_py_extended': x['extended'], 'transactions': len(tx), 'post_filing_mods': len(post)}
    bridge = x['extended'] == 'yes' and x['evidence_type'] == 'bridge_award'
    stale = bool(before) and d(before[-1]['period_of_performance_current_end_date']) < filing - timedelta(days=180)
    if bridge:
        # A bridge-style new award to the same firm after filing (run.py) is evidence on its own, whatever the
        # matched contract's own history shows.
        rec.update(decided='yes', end_before='', end_after='', raised_by='', months_added='', long_running='',
                   reason='bridge-style new award (run.py)')
    elif stale:
        rec.update(decided='unknown', end_before=before[-1]['period_of_performance_current_end_date'][:10], end_after='',
                   raised_by='', months_added='', long_running='',
                   reason='matched contract ended more than 6 months before the filing date: likely not the protested contract')
    elif not tx or not before:
        rec.update(decided='unknown', end_before='', end_after='', raised_by='', months_added='', long_running='',
                   reason='no transaction history' if not tx else 'no transaction before the filing date')
    else:
        end_before = d(before[-1]['period_of_performance_current_end_date'])
        # A raise = a modification whose end date is later than the one before it AND later than end_before
        # (an end date can be cut and then extended again; comparing with the running maximum missed that).
        prev, running, raisers = end_before, end_before, []
        for t in post:
            e = d(t['period_of_performance_current_end_date'])
            if not e:
                continue
            if e > prev and e > end_before:
                raisers.append((t['modification_number'], t['action_type_code'] or '?', t['action_date'], e))
            prev = e
            running = max(running, e)
        non_option = [r for r in raisers if r[1] != 'G']
        if non_option:
            decided, reason = 'yes', 'post-filing non-option mod raised the end date'
        elif raisers:
            decided, reason = 'no', 'only option exercises raised the end date (option_only)'
        else:
            decided, reason = 'no', 'no post-filing mod raised the end date'
        rec.update(decided=decided, end_before=end_before.isoformat(), end_after=running.isoformat(),
                   raised_by=' '.join(f'{m}({a},{dt[:10]}->{e})' for m, a, dt, e in raisers),
                   months_added=months(end_before, max(r[3] for r in non_option)) if non_option else '', reason=reason,
                   long_running='yes' if max(d(t['period_of_performance_current_end_date']) or end_before for t in tx) > filing + timedelta(days=730) else 'no')
    out.append(rec)

with open(os.path.join(HERE, 'mod_end_dates.csv'), 'w', newline='') as fh:
    w = csv.DictWriter(fh, fieldnames=list(out[0].keys()))
    w.writeheader(); w.writerows(out)
print(Counter((r['order_under_idv'], r['decided']) for r in out))
print('agreement with run.py where run.py decided:', Counter((r['run_py_extended'], r['decided']) for r in out if r['run_py_extended'] != 'unknown'))
