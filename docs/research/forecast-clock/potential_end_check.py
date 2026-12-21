#!/usr/bin/env python3
"""Does USAspending keep the potential end date on every modification? Reproducible count for the recompete-timing
draft (Limits) and Study 10 ("What we got wrong ourselves").

  python3 potential_end_check.py extract   # cached per-award histories -> potential_end_extract.csv.gz (needs S4_CACHE)
  python3 potential_end_check.py check     # potential_end_extract.csv.gz -> potential_end_counts.json, no network

The awards are the resolved awards of Study 4's original sample (the `looked_up` numbers of rows with an `award` in
outcome_v2_original.csv). The extract keeps only public columns: the looked-up number, modification number, action
date and period_of_performance_potential_end_date, one row per transaction in the per-award download.

`check` fails (exit 1) if no award fills the field, or if no award changes it between modifications: the claim this
corrects ("no public dataset keeps it per modification") would be true in that case.
"""
import csv, gzip, json, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
EXTRACT = os.path.join(HERE, 'potential_end_extract.csv.gz')
COUNTS = os.path.join(HERE, 'potential_end_counts.json')
COLS = ['looked_up', 'modification_number', 'action_date', 'period_of_performance_potential_end_date']


def awards():
    with open(os.path.join(HERE, 'outcome_v2_original.csv')) as fh:
        return sorted({r['looked_up'] for r in csv.DictReader(fh) if r['award']})


def extract():
    cache = os.environ.get('S4_CACHE') or os.path.join(HERE, 'cache-tx')
    with gzip.open(EXTRACT, 'wt', newline='') as fh:
        w = csv.writer(fh); w.writerow(COLS)
        for n in awards():
            with open(os.path.join(cache, n + '.csv'), encoding='utf-8-sig') as src:
                for r in csv.DictReader(src):
                    w.writerow([n] + [r.get(c, '') for c in COLS[1:]])


def count(rows):
    by = {}
    for r in rows:
        by.setdefault(r['looked_up'], []).append(r['period_of_performance_potential_end_date'])
    filled = sorted(n for n, v in by.items() if any(v))
    changed = sorted(n for n, v in by.items() if len({x for x in v if x}) > 1)
    return {'awards': len(by), 'transactions': sum(len(v) for v in by.values()),
            'awards_with_potential_end': len(filled), 'awards_where_it_changes': len(changed)}


def read_extract():
    with gzip.open(EXTRACT, 'rt', newline='') as fh:
        return list(csv.DictReader(fh))


def check():
    rows = read_extract()
    c = count(rows)
    expected = set(awards())
    c['matches_original_sample'] = {r['looked_up'] for r in rows} == expected
    with open(COUNTS, 'w') as fh:
        json.dump(c, fh, indent=1, sort_keys=True)
    print(json.dumps(c, sort_keys=True))
    ok = c['matches_original_sample'] and c['awards_with_potential_end'] > 0 and c['awards_where_it_changes'] > 0
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    {'extract': extract, 'check': check}.get(sys.argv[1] if len(sys.argv) > 1 else '', lambda: sys.exit(__doc__))()
