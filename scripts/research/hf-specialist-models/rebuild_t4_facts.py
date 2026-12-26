"""P1 input: rebuild the T4 parent facts for the labelled cases from the public USAspending API.

The T4 parent files (scripts/incumbent-eval/out/*parents.json) are git-ignored and not in the repo; only the 47
finder-holdout parents are frozen in docs/benchmarks/runs/2026-12-08/finder-holdout/. This fetches the same fields
build-cases.mts writes, for every KEPT/LOST PIID in a labels file, so TabPFN and the logistic baseline read the same
facts as run-eval.mts. Fidelity check: refit the logistic baseline on the rebuilt facts and compare its per-case
p_keep with the archived baseline.json (identical facts -> identical numbers).

    python3 rebuild_t4_facts.py --labels scripts/incumbent-eval/labels.json --out /tmp/t4/parents-109.json
"""
import argparse, json, sys, time, urllib.request

API = 'https://api.usaspending.gov/api/v2'
FIELDS = ['Award ID', 'Recipient Name', 'Recipient UEI', 'Awarding Agency', 'Awarding Sub Agency', 'PSC', 'NAICS',
          'Start Date', 'End Date', 'Award Amount', 'Description', 'Contract Award Type', 'generated_internal_id']


def call(path, body=None):
    for i in range(5):
        req = urllib.request.Request(API + path, data=json.dumps(body).encode() if body else None,
                                     headers={'content-type': 'application/json'} if body else {})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            if e.code == 400 or i == 4:
                raise
        except Exception:
            if i == 4:
                raise
        time.sleep(2 * 2 ** i)


def fetch(piid):
    r = call('/search/spending_by_award/', {'filters': {'award_type_codes': ['D'], 'award_ids': [piid]},
                                            'fields': FIELDS, 'limit': 10, 'page': 1})
    hits = [x for x in (r or {}).get('results', []) if x['Award ID'] == piid]
    if len(hits) != 1:
        return None, f'{len(hits)} definitive-contract matches'
    x = hits[0]
    a = call(f"/awards/{urllib.parse.quote(x['generated_internal_id'])}/") or {}
    ctr = a.get('latest_transaction_contract_data') or {}
    return {
        'id': x['generated_internal_id'], 'piid': piid, 'recipient': x['Recipient Name'], 'uei': x.get('Recipient UEI'),
        'agency': x.get('Awarding Agency'), 'sub_agency': x['Awarding Sub Agency'], 'psc': (x.get('PSC') or {}).get('code'),
        'naics': (x.get('NAICS') or {}).get('code'), 'start': x['Start Date'], 'end': x['End Date'], 'amount': x['Award Amount'],
        'description': str(x.get('Description') or '')[:240],
        'office': (a.get('awarding_agency') or {}).get('office_agency_name'),
        'parent_name': (a.get('recipient') or {}).get('parent_recipient_name'),
        'pop_state': (a.get('place_of_performance') or {}).get('state_code'),
        'base_and_all_options': a.get('base_and_all_options'),
        'extent_competed': ctr.get('extent_competed_description'),
        'offers': ctr.get('number_of_offers_received'),
        'set_aside': ctr.get('type_set_aside_description'),
        'full_description': str(a.get('description') or '')[:600],
    }, None


if __name__ == '__main__':
    import urllib.parse
    ap = argparse.ArgumentParser()
    ap.add_argument('--labels', required=True)
    ap.add_argument('--out', required=True)
    args = ap.parse_args()
    labels = json.load(open(args.labels))['labels']
    ids = sorted(k for k, v in labels.items() if v['outcome'] in ('KEPT', 'LOST'))
    parents, failed = [], {}
    for piid in ids:
        p, err = fetch(piid)
        if p:
            parents.append(p)
        else:
            failed[piid] = err
        sys.stdout.write('.' if p else 'x'); sys.stdout.flush()
    json.dump({'meta': {'source': 'USAspending API v2', 'rebuilt_at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
                        'labels': args.labels, 'failed': failed}, 'parents': parents}, open(args.out, 'w'), indent=1)
    print(f'\n{len(parents)} rebuilt, {len(failed)} failed: {failed}')
