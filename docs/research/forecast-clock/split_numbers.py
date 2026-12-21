"""Study 4, exploratory (not in plan.md): split forecast numbers that join a parent vehicle and an order number,
look up the order part in USAspending, and apply outcome.py's rule unchanged. Input: outcome.csv rows that are
not_found and longer than 17 characters. Output: split_numbers.csv. Uses outcome.py's cache (cache-tx/)."""
import csv, importlib.util, os, re
from concurrent.futures import ThreadPoolExecutor
P = os.path.dirname(os.path.abspath(__file__)) + '/'
spec = importlib.util.spec_from_file_location('o', P + 'outcome.py'); o = importlib.util.module_from_spec(spec); spec.loader.exec_module(o)
R = [r for r in csv.DictReader(open(P + 'outcome.csv')) if r['outcome'] == 'not_found' and len(r['contract_number']) > 17]
def cands(n):
    # candidate splits: an order number of 13 to 18 characters at the end, a parent number of 10+ before it
    out = []
    for L in range(13, min(18, len(n) - 9) + 1):
        tail, head = n[-L:], n[:-L]
        if re.match(r'^[A-Z0-9]{4,6}\d{2}[A-Z]', tail) and len(head) >= 10:
            out.append((tail, head))
    return out
def one(r):
    n = r['contract_number']; tried = []; failed = False
    for tail, head in cands(n):
        g = None
        for attempt in range(3):
            try: g = o.find_awards(tail); break
            except Exception: g = None
        if g is None: failed = True  # lookup error, not a confirmed miss
        tried.append(tail)
        if g and len(g) == 1:
            tx = o.history(tail, g[0])
            if tx is None: return n, tail, 'download_failed', {}
            v, extra = o.judge(tx, o.d(r['planned_quarter_end']))
            return n, tail, v, extra
        if g and len(g) > 1: return n, tail, 'ambiguous', {}
    # Unknown is never zero: if any lookup failed and nothing resolved, the row is unknown, not missing.
    return n, None, ('lookup_failed' if failed else 'still_not_found'), {'tried': tried}
with ThreadPoolExecutor(6) as ex:
    res = list(ex.map(one, R))
with open(P + 'split_numbers.csv', 'w', newline='') as fh:
    q = {r['contract_number']: r['planned_quarter_end'] for r in R}
    w = csv.writer(fh); w.writerow(['forecast_number', 'order_number', 'outcome', 'planned_quarter_end', 'end_on_plan',
                                    'months_past_plan', 'move_is_option'])
    for n, t, v, e in res: w.writerow([n, t or '', v, q[n], e.get('end_on_plan', ''), e.get('months_past_plan', ''),
                                       e.get('move_is_option', '')])
from collections import Counter
print(len(R), Counter(x[2] for x in res))
for x in res: print(x[0], x[1], x[2])
