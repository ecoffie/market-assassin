#!/usr/bin/env python3
"""Study 4 v2: print the findings tables (markdown) from outcome_v2_holdout.json and outcome_v2_original.json.
No network.  python3 report_v2.py > /dev/stdout"""
import json, os

HERE = os.path.dirname(os.path.abspath(__file__))


def load(name):
    with open(os.path.join(HERE, name)) as fh:
        return json.load(fh)


H = load('outcome_v2_holdout.json')
O = load('outcome_v2_original.json')
TIER = {'full_sample': 'full sample', 'small_sample': 'small sample', 'counts_only': 'counts only'}


def cell(r):
    if r['tier'] == 'counts_only':
        return f"{r['k']} of {r['n']} (counts only)"
    lo, hi = r['wilson95']
    return f"{r['k']} of {r['n']} = {r['pct']}% [{lo}, {hi}] ({TIER[r['tier']]})"


def med(m):
    return f"{m['median']} (n={m['n']})" if m['median'] is not None else f"— (n={m['n']}, under 10)"


ROWS1 = [('Already running more than 90 days past Q', 'already_running_past_plan'),
         ('Within 90 days of Q', 'within_90_days'),
         ('Ended more than 90 days before Q', 'ended_before_or_then_extended')]


def table(t):
    h1, h2 = t['headline1'], t['headline2']
    out = [f"Decided: {h1['decided']}", '', '| Measure | Result |', '|---|---|']
    out += [f'| {label} | {cell(h1[k])} |' for label, k in ROWS1]
    out += [f"| Median months, Q to E (already running) | {med(h1['median_months_q_to_e_already_running'])} |",
            f"| Median months, E to Q (ended before) | {med(h1['median_months_e_to_q_ended'])} |",
            f"| Kept on at the quarter (of those within 90 days) | {cell(h2['kept_on'])} |",
            f"| Median months past Q of the kept-on moves | {med(h2['median_months_past_q_kept_on'])} |",
            f"| Kept-on moves that were option exercises | {cell(h2['option_exercise'])} |"]
    return '\n'.join(out)


def inside(r, other):
    if r['tier'] == 'counts_only' or other['tier'] == 'counts_only':
        return None
    lo, hi = other['wilson95']
    return lo <= r['pct'] <= hi


def pick(J, kind, pub):
    return J[kind]['all'] if pub == 'all' else J[kind]['by_publisher'].get(pub)


def check(kind, pub='all'):
    h, o = pick(H, kind, pub), pick(O, kind, pub)
    out = []
    for label, k, part in ROWS1_2:
        a, b = h[part][k], o[part][k]
        x, y = inside(a, b), inside(b, a)
        if x is None or y is None:
            out.append(f'| {label} | {cell(a)} | {cell(b)} | not compared (counts only) |')
        else:
            out.append(f"| {label} | {cell(a)} | {cell(b)} | {'consistent' if x and y else 'FLAG: outside the other interval'} |")
    return '\n'.join(['| Measure | Holdout | Original (post hoc) | Check |', '|---|---|---|---|'] + out)


ROWS1_2 = [(l, k, 'headline1') for l, k in ROWS1] + [('Kept on at the quarter', 'kept_on', 'headline2')]

for kind in ('contract', 'vehicle'):
    print(f'## {kind}s: holdout\n'); print(table(H[kind]['all'])); print()
    print(f'### {kind}s: holdout vs original, all publishers\n'); print(check(kind)); print()
    print(f'### {kind}s: holdout by publisher\n')
    for p, t in H[kind]['by_publisher'].items():
        print(f'**{p}**\n'); print(table(t)); print()
    print(f'### {kind}s: holdout vs original, by publisher\n')
    for p in sorted(set(H[kind]['by_publisher']) & set(O[kind]['by_publisher'])):
        print(f'**{p}**\n'); print(check(kind, p)); print()
    print(f'### {kind}s: original (post hoc), all publishers and by publisher\n')
    print('**All**\n'); print(table(O[kind]['all'])); print()
    for p, t in O[kind]['by_publisher'].items():
        print(f'**{p}**\n'); print(table(t)); print()
print('## Data quality (holdout)\n'); print('```'); print(json.dumps(H['data_quality'], indent=1, sort_keys=True)); print('```')
print('\n## Data quality (original, post hoc)\n'); print('```'); print(json.dumps(O['data_quality'], indent=1, sort_keys=True)); print('```')
