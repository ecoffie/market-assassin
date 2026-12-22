"""Re-score study 5 with the wrong and doubtful contracts removed. No network.

Run from this folder: python3 contract_audit_score.py
Reads cases-v2b.csv, cases-v3.csv and contract-audit-v3.csv.
"""
import csv
import math
import statistics


def rows(name):
    with open(name, encoding='utf-8-sig') as f:
        return list(csv.DictReader(f))


def rate(k, n, z=1.96):
    p, d = k / n, 1 + z * z / n
    mid, half = (p + z * z / 2 / n) / d, z * math.sqrt(p * (1 - p) / n + z * z / 4 / n / n) / d
    return f'{k}/{n} {100 * p:.1f}% ({100 * (mid - half):.1f}-{100 * (mid + half):.1f}%)'


def line(name, rs):
    yes = [r for r in rs if r['result'] == 'YES']
    opt = [r for r in yes if r['option_only'] == 'true']
    months = [float(r['months_added']) for r in yes if r['months_added']]
    print(f"{name}: any {rate(len(yes), len(rs))} | excl. option-only {rate(len(yes) - len(opt), len(rs) - len(opt))}"
          f" | median {statistics.median(months)} ({min(months)}-{max(months)})")


verdict = {r['b_number']: r['verdict'] for r in rows('contract-audit-v3.csv')}
cases = [dict(r, group='A original') for r in rows('cases-v2b.csv')]
cases += [dict(r, group='A new' if r['stratum'] == 'A' else 'B') for r in rows('cases-v3.csv')]
cases = [r for r in cases if r['result'] in ('YES', 'NO')]
assert len(cases) == len(verdict) == 93 and all(r['b_number'] in verdict for r in cases)
for label, keep in (('as published', ('RIGHT', 'WRONG', 'DOUBTFUL')), ('confirmed only', ('RIGHT',))):
    print('##', label)
    kept = [r for r in cases if verdict[r['b_number']] in keep]
    for g in ('A original', 'A new', 'B'):
        line(g, [r for r in kept if r['group'] == g])
    line('A total', [r for r in kept if r['group'] != 'B'])
for g in ('A original', 'A new', 'B'):
    print(g, {v: sum(verdict[r['b_number']] == v for r in cases if r['group'] == g) for v in ('RIGHT', 'WRONG', 'DOUBTFUL')})
