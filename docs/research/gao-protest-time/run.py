#!/usr/bin/env python3
"""GAO incumbent protest -> did the incumbent contract get extended? (Mindy research study #5)

Reads scripts/gao-incumbent-eval/{labels.json,out/cases.json}, resolves each incumbent contract on the public
USAspending API, pulls its transactions, and writes cases.csv next to this file.
Responses are cached in ./cache (git-ignored by not being committed) so reruns are cheap.
  python3 run.py            # all cases
  python3 run.py --limit 5  # smoke test
Identification is heuristic (see findings.md). Unknown is never zero: unresolved cases stay unresolved.
"""
import csv, hashlib, json, os, re, sys, time, datetime as dt
import requests

HERE = os.path.dirname(os.path.abspath(__file__))
EVAL = os.environ.get('GAO_EVAL_DIR') or os.path.join(HERE, '..', '..', '..', 'scripts', 'gao-incumbent-eval')
# out/cases.json is git-ignored (rebuilt by build-cases.mts); set GAO_EVAL_DIR to a checkout that has it
API = 'https://api.usaspending.gov/api/v2/'
CACHE = os.path.join(HERE, 'cache'); os.makedirs(CACHE, exist_ok=True)
CT = ['A', 'B', 'C', 'D']
IDV = ['IDV_A', 'IDV_B', 'IDV_B_A', 'IDV_B_B', 'IDV_B_C', 'IDV_C', 'IDV_D', 'IDV_E']
STOP = set('the and for of to in a an services service contract support program systems system with from this that agency federal department'.split())
SUBTIER = {'Department of the Army': 'Department of the Army', 'Department of the Navy': 'Department of the Navy',
           'Department of the Air Force': 'Department of the Air Force', 'Defense Logistics Agency': 'Defense Logistics Agency',
           'Defense Information Systems Agency': 'Defense Information Systems Agency',
           'U.S. Army Special Operations Command': 'Department of the Army',
           'Defense Intelligence Agency': 'Defense Intelligence Agency',
           'National Geospatial-Intelligence Agency': 'National Geospatial-Intelligence Agency'}
EXT_RE = re.compile(r'extend|extension|bridge|52\.217|period of performance|pop\b|stop.?work|short.?term|interim|continuity', re.I)


def call(method, path, body=None, params=None):
    key = hashlib.md5(json.dumps([method, path, body, params], sort_keys=True).encode()).hexdigest()
    fp = os.path.join(CACHE, key + '.json')
    if os.path.exists(fp):
        return json.load(open(fp))
    for attempt in range(4):
        try:
            r = requests.request(method, API + path, json=body, params=params, timeout=60)
            if r.status_code == 200:
                d = r.json(); json.dump(d, open(fp, 'w')); time.sleep(0.4); return d
            if r.status_code in (429, 500, 502, 503, 504):
                time.sleep(3 * (attempt + 1)); continue
            return {'_error': r.status_code, '_text': r.text[:200]}
        except requests.RequestException as e:
            time.sleep(3)
    return {'_error': 'network'}


def clean_name(n):
    n = n.split(';')[0].split(' dba ')[0].split(' d/b/a')[0].split('--')[0]
    n = re.sub(r',?\s*(Inc|LLC|L\.L\.C|LLP|Corp|Corporation|Company|Co|L\.C|LP|Limited Partnership)\.?\s*$', '', n.strip(), flags=re.I)
    return n.strip(' ,.')


def agency_of(facts):
    m = re.findall(r'(?:issued by|by) the ((?:Department|Agency|U\.S\.|Defense|Social|General|National|Office|Federal)[A-Za-z ,&\'-]{3,60}?)(?:\s*\(|,| for | to )', facts[:3000])
    return m[0].strip() if m else ''


def toks(s):
    return {w for w in re.findall(r'[a-z]{4,}', (s or '').lower()) if w not in STOP}


def norm(s):
    return re.sub(r'[^A-Z0-9]', '', (s or '').upper())


def search(name, agency, d0, d1, types):
    filt = {'recipient_search_text': [name], 'award_type_codes': types,
            'time_period': [{'start_date': d0, 'end_date': d1}]}
    sub = SUBTIER.get(agency)
    if sub:
        filt['agencies'] = [{'type': 'awarding', 'tier': 'subtier', 'name': sub}]
    elif agency:
        filt['agencies'] = [{'type': 'awarding', 'tier': 'toptier', 'name': agency}]
    body = {'filters': filt, 'fields': ['Award ID', 'Recipient Name', 'Start Date', 'End Date', 'Award Amount', 'Description',
                                       'Awarding Agency', 'Awarding Sub Agency', 'Contract Award Type'],
            'limit': 100, 'sort': 'Award Amount', 'order': 'desc'}
    d = call('POST', 'search/spending_by_award/', body)
    return d.get('results', []), d.get('_error')


def iso(s):
    return dt.date.fromisoformat(s[:10]) if s else None


def resolve(c, lab):
    facts = c['facts'] + ' ' + lab['incumbent_evidence']
    pub = iso(c['published_date']); filing = pub - dt.timedelta(days=100)
    name = clean_name(c['case_name']); agency = agency_of(c['facts'])
    d0 = (filing - dt.timedelta(days=365 * 6)).isoformat(); d1 = (pub + dt.timedelta(days=30)).isoformat()
    cands, err = [], None
    for types in (CT, IDV):
        for ag in ([agency, ''] if agency else ['']):
            res, err = search(name, ag, d0, d1, types)
            for r in res:
                r['_agency_filtered'] = bool(ag)
            cands += res
            if res and ag: break
        if cands: break
    # incumbent contract must have been live around the protest: start <= filing, end >= filing - 120 days
    live = [r for r in cands if r['Start Date'] and r['End Date'] and iso(r['Start Date']) <= filing
            and iso(r['End Date']) >= filing - dt.timedelta(days=120)]
    ft = toks(c['facts'][:4000])
    ftn = norm(facts)
    for r in live:
        r['_overlap'] = len(toks(r['Description']) & ft)
        r['_named'] = len(norm(r['Award ID'])) >= 8 and norm(r['Award ID']) in ftn
    live.sort(key=lambda r: (r['_named'], r['_overlap'], r['Award Amount'] or 0), reverse=True)
    info = {'name': name, 'agency': agency, 'filing': filing, 'n_cands': len(cands), 'n_live': len(live), 'err': err}
    if not live:
        info.update(conf='unresolved', reason='no USAspending contract for recipient in window' if not err else f'api error {err}')
        return info, None
    top = live[0]
    second = live[1] if len(live) > 1 else None
    agency_ok = (not agency) or top['_agency_filtered'] or agency.lower() in (top['Awarding Sub Agency'] + top['Awarding Agency']).lower()
    if top['_named']:
        conf = 'high'
    elif len(live) == 1 and top['_overlap'] >= 1 and agency_ok:
        conf = 'medium'
    elif top['_overlap'] >= 2 and agency_ok and (second is None or top['_overlap'] > second['_overlap'] + 0):
        conf = 'medium'
    else:
        conf = 'unresolved'
    info['conf'] = conf
    if conf == 'unresolved':
        info['reason'] = f"{len(live)} candidate contracts, none distinguishable by text overlap/agency (top {top['Award ID']} overlap {top['_overlap']})"
        return info, None
    return info, top


def main():
    lim = int(sys.argv[sys.argv.index('--limit') + 1]) if '--limit' in sys.argv else 10**9
    labs = json.load(open(os.path.join(EVAL, 'labels.json')))['labels']
    cases = json.load(open(os.path.join(EVAL, 'out', 'cases.json')))['cases'][:lim]
    rows = []
    for i, c in enumerate(cases):
        lab = labs[c['id']]
        info, top = resolve(c, lab)
        row = {'b_number': lab['b_number'], 'published_date': c['published_date'], 'outcome': lab['outcome'],
               'agency': info['agency'], 'protester': info['name'], 'piid': '', 'recipient_on_usaspending': '', 'confidence': info['conf'],
               'filing_date_est': info['filing'].isoformat(), 'filing_date_source': 'estimated: published_date - 100 days',
               'extended': 'unknown', 'months_added': '', 'evidence': info.get('reason', ''), 'source_urls': ''}
        if top:
            ev = extension(top, info['filing'])
            row.update(piid=top['Award ID'], recipient_on_usaspending=top['Recipient Name'],
                       awarding=f"{top['Awarding Agency']} / {top['Awarding Sub Agency']}", **{k: v for k, v in ev.items() if k in COLS})
            row['pop_start'] = top['Start Date']
        rows.append(row)
        print(i, lab['b_number'], row['confidence'], row['piid'], row['extended'], flush=True)
    write(rows)


WORDS = {'one': 1, 'two': 2, 'three': 3, 'four': 4, 'five': 5, 'six': 6, 'seven': 7, 'eight': 8, 'nine': 9, 'ten': 10, 'eleven': 11, 'twelve': 12}
STRICT = re.compile(r'extend|extension|bridge|52\.217|stop.?work|short.?term|interim|stop.?gap', re.I)
BRIDGE_AWARD = re.compile(r'bridge|interim|extension|short.?term|stop.?gap', re.I)


def months_from_text(t):
    """Duration stated in a mod description, in months; None if not stated. Only explicit numbers are used."""
    t = (t or '').lower()
    p = re.search(r'\((\d+)\)\s*(month|day)', t)
    if p:
        n = int(p.group(1)); return round(n / 30.4, 1) if p.group(2) == 'day' else float(n)
    m = re.search(r'(\d+|' + '|'.join(WORDS) + r')\s*(?:\(\d+\)\s*)?[- ]?(month|day)', t)
    if not m: return None
    n = int(m.group(1)) if m.group(1).isdigit() else WORDS[m.group(1)]
    return round(n / 30.4, 1) if m.group(2) == 'day' else float(n)


def months_between(a, b):
    return round((b - a).days / 30.4, 1)


def extension(top, filing):
    gid = top.get('generated_internal_id')
    out = {'extended': 'unknown', 'months_added': '', 'evidence': '', 'source_urls': '', 'current_end': '', 'months_end_after_filing': '',
           'post_filing_mods': '', 'evidence_type': '', 'option_exercised_post_filing': ''}
    det = call('GET', f'awards/{gid}/')
    pop = det.get('period_of_performance') or {}
    # Unknown is never zero: a failed or capped transaction fetch is an incomplete history, so it can show an
    # extension that is there but can never prove there was none.
    gaps = []
    if det.get('_error'):
        gaps.append(f"award detail fetch failed ({det['_error']})")
    txs, page = [], 1
    while True:
        d = call('POST', 'transactions/', {'award_id': gid, 'limit': 100, 'page': page, 'sort': 'action_date', 'order': 'asc'})
        if d.get('_error') or 'results' not in d:
            gaps.append(f"transactions page {page} fetch failed ({d.get('_error', 'no results field')})"); break
        txs += d['results']
        if not d.get('page_metadata', {}).get('hasNext'): break
        if page >= 10:
            gaps.append('transaction history longer than 10 pages, not fully read'); break
        page += 1
    out['source_urls'] = f'https://www.usaspending.gov/award/{gid}'
    end = iso(pop.get('end_date'))
    post = [t for t in txs if t['action_date'] and iso(t['action_date']) >= filing]
    # modifications only (mod 0 / award itself excluded)
    post = [t for t in post if str(t.get('modification_number') or '0') not in ('0', '00000', 'P00000')]
    out['post_filing_mods'] = len(post)
    if end:
        out['current_end'] = end.isoformat(); out['months_end_after_filing'] = months_between(filing, end)
    opt = [t for t in post if 'OPTION' in (t.get('action_type_description') or '').upper()]
    out['option_exercised_post_filing'] = 'yes' if opt else 'no'
    strict = [t for t in post if STRICT.search(t.get('description') or '')]
    ev = []
    if strict:
        out['extended'] = 'yes'; out['evidence_type'] = 'mod_text'
        ms = [m for m in (months_from_text(t['description']) for t in strict) if m]
        out['months_added'] = sum(ms) if ms else ''
        ev += [f"{t['action_date']} mod {t['modification_number']} [{t.get('action_type_description')}]: {(t['description'] or '')[:140]}" for t in strict[:3]]
        if not ms:
            ev.append('months added not stated in mod text')
    elif gaps:
        ev.append('incomplete record, extension cannot be ruled in or out: ' + '; '.join(gaps))
    elif not post or (end and end <= filing + dt.timedelta(days=30)):
        out['extended'] = 'no'
        ev.append('no modification after filing date' if not post else f'current PoP end {end} is not after filing date + 30 days')
    else:
        ev.append(f'{len(post)} post-filing mod(s), none with extension wording; PoP end {end}; original end date not available from API, so extension cannot be ruled in or out')
    if opt:
        ev.append('option exercised post-filing: ' + '; '.join(f"{t['action_date']} mod {t['modification_number']}" for t in opt[:2]))
    # bridge-style new award to same recipient after filing
    if out['extended'] != 'yes':
        res, err = search_after(top, filing)
        if err and out['extended'] == 'no':
            # the bridge-award check failed, so "no extension" is not proven
            out['extended'] = 'unknown'
            ev.append(f'bridge-award search failed ({err}), so a bridge award cannot be ruled out')
        for r in res:
            if BRIDGE_AWARD.search(r['Description'] or '') and r['Award ID'] != top['Award ID']:
                out['extended'] = 'yes'; out['evidence_type'] = 'bridge_award'
                if r['Start Date'] and r['End Date']:
                    out['months_added'] = months_between(iso(r['Start Date']), iso(r['End Date']))
                ev.append(f"bridge-style new award {r['Award ID']} start {r['Start Date']} end {r['End Date']}: {(r['Description'] or '')[:120]}")
                out['source_urls'] += f" https://www.usaspending.gov/award/{r['generated_internal_id']}"
                break
    out['evidence'] = ' | '.join(ev)
    return out


def search_after(top, filing):
    filt = {'recipient_search_text': [top['Recipient Name']], 'award_type_codes': CT,
            'time_period': [{'start_date': filing.isoformat(), 'end_date': (filing + dt.timedelta(days=550)).isoformat()}],
            'agencies': [{'type': 'awarding', 'tier': 'subtier', 'name': top['Awarding Sub Agency']}]}
    d = call('POST', 'search/spending_by_award/', {'filters': filt, 'fields': ['Award ID', 'Start Date', 'End Date', 'Description'],
                                                  'limit': 100, 'sort': 'Start Date', 'order': 'asc'})
    return [r for r in d.get('results', []) if r.get('Start Date') and iso(r['Start Date']) >= filing], d.get('_error')


COLS = ['b_number', 'published_date', 'outcome', 'agency', 'protester', 'piid', 'recipient_on_usaspending', 'awarding', 'confidence',
        'filing_date_est', 'filing_date_source', 'extended', 'months_added', 'evidence_type', 'option_exercised_post_filing', 'post_filing_mods',
        'pop_start', 'current_end', 'months_end_after_filing', 'evidence', 'source_urls']


def write(rows):
    with open(os.path.join(HERE, 'cases.csv'), 'w', newline='') as f:
        w = csv.DictWriter(f, COLS, extrasaction='ignore'); w.writeheader()
        for r in rows: w.writerow(r)


if __name__ == '__main__':
    main()
