#!/usr/bin/env python3
"""Study 5 comparison group: do protested incumbents keep working more often than matched contracts nobody protested?
Implements comparison-plan.md (v2). Public USAspending data only, $0.

  python3 comparison.py check     # no network: rebuild the protested side (must give 16 of 33) and run self-checks
  python3 comparison.py pull      # network, ONLY after the plan passes review: build the frozen candidate pools
  python3 comparison.py measure   # network, ONLY after review: pick controls, download histories, judge them
  python3 comparison.py report    # no network: matched-set table and the bootstrap interval from comparison.csv

The measurement is end_dates.py's judge() unchanged, plus run.py's bridge-award search, so both sides are read the
same way. Unknown is never zero: a failed download or a failed bridge search makes a control 'unknown' (counted,
outside every rate), never 'not kept'.
"""
import csv, datetime as dt, hashlib, importlib.util, json, os, random, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
SEED = 20261222
B = 10000
CONTROLS_PER_SET = 3
DOWNLOAD_CAP = 40          # candidate histories read per matched set and ladder step, at most
LADDER = [(90, 2.0), (180, 2.0), (180, 4.0)]   # (end-date window in days, amount factor); each step is logged
SHORT_OPTION_MONTHS = 6.0
POOL_PAGES = 10            # spending_by_award pages of 100; more than this is flagged pool_truncated


def _load(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, name + '.py'))
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m


def d(s):
    return dt.date.fromisoformat(s[:10]) if s and len(s) >= 10 else None


def kept_from(verdict, months_added, bridge):
    """The study's outcome, both sides: kept working = a non-option end-date move, a short option (6 months or less),
    or a bridge-style new award. verdict 'unknown' or bridge None (search failed, nothing else found) -> 'unknown'."""
    if verdict in ('unknown', 'not_live', None):
        return 'unknown'
    if verdict == 'extension':
        return 'kept'
    if verdict == 'option' and months_added is not None and months_added <= SHORT_OPTION_MONTHS:
        return 'kept'
    if bridge is True:
        return 'kept'
    if bridge is None:
        return 'unknown'
    return 'not_kept'


def load_protested(here=HERE):
    """The frozen protested group: end_dates.csv rows whose protester matches the USAspending recipient and whose
    contract was running at the estimated filing date (33 on 2026-12-17). Bridge awards come from run.py's pass
    (cases.csv evidence_type == bridge_award)."""
    cases = {r['b_number']: r for r in csv.DictReader(open(os.path.join(here, 'cases.csv')))}
    out = []
    for r in csv.DictReader(open(os.path.join(here, 'end_dates.csv'))):
        if r['protester_matches_recipient'] != 'yes' or r['verdict'] == 'not_live':
            continue
        c = cases.get(r['b_number'], {})
        m = float(r['months_added']) if r['months_added'] else None
        bridge = c.get('evidence_type') == 'bridge_award'
        out.append({'b_number': r['b_number'], 'piid': r['piid'], 'filing': d(r['filing_date_est']),
                    'end_before': d(r['end_before_filing']), 'verdict': r['verdict'], 'months_added': m,
                    'awarding': c.get('awarding', ''), 'recipient': r['recipient_on_usaspending'],
                    'gid': (c.get('source_urls') or '').split('/award/')[1].split()[0] if '/award/' in (c.get('source_urls') or '') else '',
                    'outcome': kept_from(r['verdict'], m, bridge)})
    return out


STOP = {'inc', 'llc', 'l', 'corp', 'corporation', 'company', 'co', 'the', 'ltd', 'lp', 'llp', 'dba', 'pllc', 'pc'}


def norm_name(s):
    """Company name compared whole, after dropping punctuation and legal suffixes: 'Acme Corp.' == 'ACME, Inc.'.
    Token overlap is not used: shared words such as 'solutions' would exclude unrelated firms."""
    return ' '.join(w for w in re.findall(r'[a-z0-9]+', (s or '').lower()) if w not in STOP)


def order_key(gid, b_number):
    return hashlib.md5((gid + b_number).encode()).hexdigest()


def prefilter(row, p, excluded_names):
    """Pool rows that cannot be controls, decided without a download. Returns a reason, or '' if the row may be read.
    Current end before the filing date: the contract is over by its own latest record (a later shortening is rare and
    could only remove an eligible control, never add an ineligible one)."""
    if row.get('generated_internal_id') == p['gid']:
        return 'protested award'
    n = norm_name(row.get('Recipient Name'))
    if n == norm_name(p['recipient']):
        return 'same recipient as the protested contract'
    if n in excluded_names:
        return 'recipient protested within 2 years'
    end, start = d(row.get('End Date')), d(row.get('Start Date'))
    if end is None or start is None:
        return 'no start or end date'
    if end < p['filing'] or start > p['filing']:
        return 'not running at the filing date by its own dates'
    return ''


def eligible(tx, filing, end_p, window_days, judge_mod):
    """From the control's own history, by end_dates.py's rule: its end in force on the protested filing date must be on
    or after that date and within window_days of the protested contract's end in force. Returns (ok, end_in_force)."""
    before = [x for x in tx if d(x['action_date']) < filing]
    e = judge_mod.end_in_force(before)
    if e is None or e < filing:
        return False, e
    return abs((e - end_p).days) <= window_days, e


def bootstrap(sets, b=B, seed=SEED):
    """sets: list of (protested_kept 0/1, [control kept 0/1 ...]) for sets with at least one decided control.
    Statistic: protested kept share minus pooled control kept share. Resamples whole matched sets. Returns
    (point, lo, hi) in percentage points, percentile 95% interval."""
    def stat(ss):
        p = sum(s[0] for s in ss) / len(ss)
        cs = [c for s in ss for c in s[1]]
        return 100 * (p - sum(cs) / len(cs))
    rng = random.Random(seed)
    draws = sorted(stat([sets[rng.randrange(len(sets))] for _ in sets]) for _ in range(b))
    return round(stat(sets), 1), round(draws[int(0.025 * b)], 1), round(draws[int(0.975 * b) - 1], 1)


def check():
    p = load_protested()
    kept = sum(1 for x in p if x['outcome'] == 'kept')
    ok = len(p) == 33 and kept == 16 and all(x['gid'] and x['awarding'] for x in p)
    print(json.dumps({'protested': len(p), 'kept': kept, 'not_kept': sum(1 for x in p if x['outcome'] == 'not_kept'),
                      'unknown': sum(1 for x in p if x['outcome'] == 'unknown'),
                      'missing_award_or_agency': [x['b_number'] for x in p if not (x['gid'] and x['awarding'])]}))
    return 0 if ok else 1


def network_stage(name):
    sys.exit(f'{name}: not run before comparison-plan.md passes independent review (plan "Order of work").')


if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else ''
    if cmd == 'check':
        sys.exit(check())
    if cmd in ('pull', 'measure'):
        network_stage(cmd)
    if cmd == 'report':
        network_stage(cmd)
    sys.exit(__doc__)
