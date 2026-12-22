#!/usr/bin/env python3
"""Study 5 comparison (comparison-plan.md v3): after an incumbent loses its recompete, how often does it keep working
past its end date, with a GAO protest (33 contracts, already measured) and without a known one (T4 lost recompetes)?

  python3 comparison.py check      # no network: rebuild the protested side, must give 16 of 33
  python3 comparison.py controls   # network, no outcomes: freeze controls.csv (needs GAO_CSV, the pinned GAO dataset file)
  python3 comparison.py recheck    # network, protested side only: corrected bridge search on the 17 'not kept'
  python3 comparison.py run        # network: ONLY after the plan passes review. Downloads histories, writes comparison.csv
  python3 comparison.py report     # no network: shares, difference and intervals from comparison.csv

Both sides are read by end_dates.py's judge() unchanged. Unknown is never zero: a failed download or bridge search is
'unknown', counted and left out of every share."""
import csv, datetime as dt, importlib.util, json, math, os, re, sys, time
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
API = 'https://api.usaspending.gov/api/v2/'
REVIEWED = False            # set to True in the commit that records the review PASS; run() refuses until then
SHORT_MONTHS = 6.0
BRIDGE_DAYS = 550
BRIDGE = re.compile(r'bridge|interim|extension|short.?term|stop.?gap', re.I)   # run.py's BRIDGE_AWARD wording
LABELS = os.path.join(HERE, '..', '..', '..', 'scripts', 'incumbent-eval', 'followon-labels-109.json')
GROUPS = (['A', 'B', 'C', 'D'], ['IDV_A', 'IDV_B', 'IDV_B_A', 'IDV_B_B', 'IDV_B_C', 'IDV_C', 'IDV_D', 'IDV_E'])


def _load(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, name + '.py'))
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m


def rows_of(name):
    with open(os.path.join(HERE, name), encoding='utf-8') as fh:
        return list(csv.DictReader(fh))


def d(s):
    return dt.date.fromisoformat(s[:10]) if s and len(s) >= 10 else None


def kept_from(verdict, months, bridge):
    """kept = non-option end-date move, option of 6 months or less, or bridge award. bridge None = search failed."""
    if verdict == 'extension' or bridge is True:
        return 'kept'
    if verdict == 'option' and months is None:
        return 'unknown'
    if verdict == 'option' and months <= SHORT_MONTHS:
        return 'kept'
    if verdict in ('option', 'no'):
        return 'unknown' if bridge is None else 'not_kept'
    return 'unknown'


def load_protested():
    cases = {r['b_number']: r for r in rows_of('cases.csv')}
    out = []
    for r in rows_of('end_dates.csv'):
        if r['protester_matches_recipient'] != 'yes' or r['verdict'] == 'not_live':
            continue
        c = cases[r['b_number']]
        m = float(r['months_added']) if r['months_added'] else None
        f, e = d(r['filing_date_est']), d(r['end_before_filing'])
        gid = c['source_urls'].split('/award/')[1].split()[0]
        out.append({'group': 'protested', 'id': r['b_number'], 'award_id': gid, 'recipient': r['recipient_on_usaspending'],
                    'start': f, 'end_before': e, 'days_left': (e - f).days, 'verdict': r['verdict'], 'months_added': m,
                    'type': 'definitive' if gid.endswith('_-NONE-_-NONE-') else 'order',
                    'outcome': kept_from(r['verdict'], m, c.get('evidence_type') == 'bridge_award')})
    return out


SUFFIX = r'\b(incorporated|inc|l\s*l\s*c|l\s*c|l\s*l\s*p|l\s*p|p\s*l\s*l\s*c|p\s*c|corporation|corp|company|co|limited|ltd|partnership|the)\b'
DBA_RE = re.compile(r'\bd\s*[/.]?\s*b\s*[/.]?\s*a\.?\b', re.I)
DASH_TAIL = re.compile(r'\s*(?:--|\u2013|\u2014)\s*')


def norm_name(s):
    """Whole-name comparison: d/b/a part, punctuation and legal suffixes removed. 'Acme, L.L.C.' == 'ACME LLC'."""
    s = DBA_RE.split((s or '').lower(), maxsplit=1)[0]
    return ' '.join(re.sub(SUFFIX, ' ', re.sub(r'[^a-z0-9]+', ' ', s)).split())


def case_names(s):
    """GAO 'Case Name': split protesters on ';', keep both legal and d/b/a names, and drop '--Reconsideration'/'--Costs' tails."""
    out = set()
    for part in (s or '').split(';'):
        for cand in DBA_RE.split(part, maxsplit=1):
            n = norm_name(DASH_TAIL.split(cand, maxsplit=1)[0])
            if n:
                out.add(n)
    return out


def req(method, path, **k):
    """Parsed JSON, or None after 3 failures. Every caller turns None into unknown / lookup_failed, never 'none found'."""
    import requests
    for a in range(3):
        try:
            r = requests.request(method, API + path, timeout=60, **k)
            if r.status_code == 200:
                return r.json()
            why = f'HTTP {r.status_code}'
        except (requests.RequestException, ValueError) as e:
            why = repr(e)[:200]
        time.sleep(3 * (a + 1))
    print(f'request failed, recorded as unknown: {path}: {why}', file=sys.stderr)
    return None


def find_award(number, call=req):
    """(status, award id): exactly one USAspending award with this number, else not_found / ambiguous / lookup_failed."""
    want, hits = re.sub(r'\W', '', number).upper(), set()
    for g in GROUPS:
        j = call('POST', 'search/spending_by_award/', json={'filters': {'award_ids': [number], 'award_type_codes': g},
                                                           'fields': ['Award ID'], 'limit': 50})
        if j is None:
            return 'lookup_failed', None
        hits |= {h['generated_internal_id'] for h in j['results'] if re.sub(r'\W', '', h['Award ID'] or '').upper() == want}
    return ('ok', hits.pop()) if len(hits) == 1 else ('ambiguous' if hits else 'not_found', None)


def bridge_award(recipient, subagency, award_id, start, call=req):
    """True / False / None (failed or truncated). A new award to the SAME firm (whole name) and sub-agency, starting
    within 550 days after start, with bridge wording. Newest first, so a firm with many old awards is not cut off."""
    stop = start + dt.timedelta(days=BRIDGE_DAYS)
    filt = {'recipient_search_text': [recipient], 'award_type_codes': GROUPS[0],
            'time_period': [{'start_date': str(start), 'end_date': str(stop)}]}
    if subagency:
        filt['agencies'] = [{'type': 'awarding', 'tier': 'subtier', 'name': subagency}]
    for page in range(1, 11):
        j = call('POST', 'search/spending_by_award/', json={
            'filters': filt,
            'fields': ['Award ID', 'Recipient Name', 'Start Date', 'Description', 'Awarding Sub Agency'],
            'limit': 100, 'page': page, 'sort': 'Start Date', 'order': 'desc'})
        if not isinstance(j, dict) or 'results' not in j or 'page_metadata' not in j:
            return None
        for r in j['results']:
            s = d(r.get('Start Date'))
            if (s and start <= s <= stop and r.get('generated_internal_id') != award_id
                    and norm_name(r.get('Recipient Name')) == norm_name(recipient)
                    and r.get('Awarding Sub Agency') == subagency and BRIDGE.search(r.get('Description') or '')):
                return True
        last = d(j['results'][-1].get('Start Date')) if j['results'] else None
        if not j['page_metadata'].get('hasNext') or (last and last < start):
            return False
    return None


def newcombe(k1, n1, k2, n2, z=1.959964):
    """Difference of two independent shares in points, with Newcombe's 95% (Wilson-based) interval."""
    def w(k, n):
        p, q = k / n, 1 + z * z / n
        m, h = (p + z * z / (2 * n)) / q, z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / q
        return p, m - h, m + h
    p1, l1, u1 = w(k1, n1); p2, l2, u2 = w(k2, n2); x = p1 - p2
    return tuple(round(100 * v, 1) for v in (x, x - math.hypot(p1 - l1, u2 - p2), x + math.hypot(u1 - p1, p2 - l2)))


def check():
    p = load_protested(); kept = sum(x['outcome'] == 'kept' for x in p)
    print(json.dumps({'protested': len(p), 'kept': kept, 'unknown': sum(x['outcome'] == 'unknown' for x in p)}))
    return 0 if (len(p), kept) == (33, 16) else 1


def controls():
    """Freeze the control list. Reads no end-date move, so no outcome is seen here."""
    csv.field_size_limit(10 ** 9)
    with open(os.environ['GAO_CSV'], encoding='utf-8-sig', errors='replace') as fh:
        gao = [(case_names(r['Case Name']), r) for r in csv.DictReader(fh)]
    with open(LABELS) as fh:
        lost = {k: v for k, v in json.load(fh)['labels'].items() if v['outcome'] == 'LOST'}

    def one(item):
        piid, lab = item
        rec = {'piid': piid, 'followon': lab['followon']}
        st, gid = find_award(piid); rec['award_id'] = gid or ''
        st2, fo = find_award(lab['followon'].strip())
        a = req('GET', f'awards/{gid}/') if gid else None
        b = req('GET', f'awards/{fo}/') if fo else None
        if not a or not b or not b.get('date_signed'):
            rec['status'] = f'no date: contract {st}, follow-on {st2}'; return rec
        s = d(b['date_signed'])
        rec.update(recipient=a['recipient']['recipient_name'], subagency=a['awarding_agency']['subtier_agency']['name'], start=str(s))
        hits = [r for names, r in gao if norm_name(rec['recipient']) in names and near(r, s)]
        rec['status'] = 'protested: ' + (hits[0].get('B-Number') or hits[0]['Case Name'])[:60] if hits else 'ok'
        return rec
    with ThreadPoolExecutor(6) as ex:
        out = sorted(ex.map(one, sorted(lost.items())), key=lambda r: r['piid'])
    with open(os.path.join(HERE, 'controls.csv'), 'w', newline='') as fh:
        w = csv.DictWriter(fh, ['piid', 'award_id', 'recipient', 'subagency', 'followon', 'start', 'status']); w.writeheader(); w.writerows(out)
    for r in out:
        print(r['piid'], r.get('start', ''), r['status'])


def recheck():
    """Re-run the corrected bridge search on the protested contracts counted 'not kept' (run.py's search neither checked
    the recipient nor reached new awards for firms with 100 or more older ones). Writes protested_bridges.csv."""
    cases = {r['b_number']: r['awarding'] for r in rows_of('cases.csv')}
    p = [x for x in load_protested() if x['outcome'] == 'not_kept']
    with ThreadPoolExecutor(6) as ex:
        found = list(ex.map(lambda x: bridge_award(x['recipient'], cases[x['id']].split(' / ', 1)[1], x['award_id'], x['start']), p))
    with open(os.path.join(HERE, 'protested_bridges.csv'), 'w', newline='') as fh:
        w = csv.writer(fh); w.writerow(['b_number', 'award_id', 'recipient', 'subagency', 'bridge_found'])
        for x, f in zip(p, found):
            w.writerow([x['id'], x['award_id'], x['recipient'], cases[x['id']].split(' / ', 1)[1], {True: 'yes', False: 'no', None: 'unknown'}[f]])
    print({k: found.count(k) for k in (True, False, None)})


def gao_date(r):
    for f in ('%b %d, %Y', '%B %d, %Y'):
        try:
            return dt.datetime.strptime((r.get('Published Date') or '').strip(), f).date()
        except ValueError:  # trap-ok: tries the next format; an unreadable date stays None and near() counts it as a protest
            pass
    return None


def near(r, start):
    """A decision published from the signing date to a year after it. An undated decision counts, to be safe."""
    g = gao_date(r)
    return g is None or start <= g <= start + dt.timedelta(days=365)


def judge_control(c, tx, bridge, end_dates):
    """One comparison.csv row for a control, from its history tx (None = download failed)."""
    s = d(c['start']); rec = {'group': 'lost_no_known_protest', 'id': c['piid'], 'award_id': c['award_id'], 'start': str(s), 'type': 'definitive'}
    if tx is None:
        return {**rec, 'verdict': 'unknown', 'outcome': 'unknown'}
    v, e0, first = end_dates.judge(tx, s)
    m = round((first[2] - e0).days / 30.44, 1) if first else None
    return {**rec, 'verdict': v, 'end_before': str(e0 or ''), 'days_left': (e0 - s).days if e0 else '', 'months_added': '' if m is None else m,
            'outcome': 'ended_before' if v == 'not_live' else kept_from(v, m, bridge)}


def run():
    if not REVIEWED:
        sys.exit('run: refused until comparison-plan.md passes independent review (REVIEWED is False).')
    ed = _load('end_dates')
    cs = [c for c in rows_of('controls.csv') if c['status'] == 'ok']

    def one(c):
        tx = None
        for _ in range(3):
            tx = ed.history(c['award_id'], c['award_id'])   # cached by award id, not by contract number
            if tx:
                break
        r = judge_control(c, tx or None, False, ed)
        if r['outcome'] == 'not_kept':
            r = judge_control(c, tx, bridge_award(c['recipient'], c['subagency'], c['award_id'], d(c['start'])), ed)
        return r
    with ThreadPoolExecutor(6) as ex:
        out = load_protested() + list(ex.map(one, cs))
    cols = ['group', 'id', 'award_id', 'type', 'start', 'end_before', 'days_left', 'verdict', 'months_added', 'outcome']
    with open(os.path.join(HERE, 'comparison.csv'), 'w', newline='') as fh:
        w = csv.DictWriter(fh, cols, extrasaction='ignore'); w.writeheader(); w.writerows(out)
    report()


def summarize(rows):
    """Primary, sensitivity rows and worst cases. rows: comparison.csv dicts."""
    def split(f=lambda r: True):
        o = {}
        for g in ('protested', 'lost_no_known_protest'):
            x = [r for r in rows if r['group'] == g and f(r)]
            o[g] = (sum(r['outcome'] == 'kept' for r in x), sum(r['outcome'] in ('kept', 'not_kept') for r in x), sum(r['outcome'] == 'unknown' for r in x))
        return o
    res = {}
    for name, f in (('all', lambda r: True), ('90 days or less left', lambda r: r['days_left'] != '' and int(r['days_left']) <= 90),
                    ('definitive contracts only', lambda r: r['type'] == 'definitive')):
        s = split(f); (k1, n1, u1), (k2, n2, u2) = s['protested'], s['lost_no_known_protest']
        res[name] = {'protested': [k1, n1, u1], 'control': [k2, n2, u2]}
        if n1 and n2:
            res[name]['difference'] = newcombe(k1, n1, k2, n2)
            res[name]['if_unknown_all_kept_or_none'] = [newcombe(k1, n1, k2 + u2, n2 + u2), newcombe(k1, n1, k2, n2 + u2)]
    return res


def claim(s):
    """The only sentence the primary row allows (comparison-plan.md, 'What we may say')."""
    (_, n1, u1), (_, n2, u2) = s['protested'], s['control']
    if n2 < 20 or u2 > 0.2 * (n2 + u2):
        return 'too few decided controls: report counts only, no comparison'
    ranges = [s['difference']] + s['if_unknown_all_kept_or_none']
    if all(lo > 0 for _, lo, _ in ranges) or all(hi < 0 for _, _, hi in ranges):
        return 'the shares differ in these two groups; not shown to be caused by the protest'
    return 'no difference shown; the study can only see a large one'


def report():
    rows = rows_of('comparison.csv'); s = summarize(rows)
    print(json.dumps({**s, 'controls_ended_before_award': sum(r['outcome'] == 'ended_before' for r in rows), 'claim': claim(s['all'])}, indent=1))


if __name__ == '__main__':
    cmd = {'check': check, 'controls': controls, 'recheck': recheck, 'run': run, 'report': report}.get(sys.argv[1] if len(sys.argv) > 1 else '')
    sys.exit(cmd() if cmd else __doc__)
