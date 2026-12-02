#!/usr/bin/env python3
"""
Builds the SYNTHETIC tool responses for the MRR regression cases (MRR-09).

Every firm, UEI, CAGE and office here is invented ("Synthetic Firm NN", UEIs SYN...). No customer, person, pilot office
or real vendor identity appears. The shapes copy the real tool outputs (assess_market_depth, search_past_contracts,
get_keyword_coverage, get_pricing_intel, get_sba_goaling_share) so the generator runs its real parsing paths.

Each case is designed to exercise a path later MRR items change:
  541330-R425-FL  thin, partially sampled market with SBA size-exception (E) firms, a full (capped) §9 page of 50 with a reported total
  333318-6910-FL  state-scoped manufacturing NAICS, exhaustive sample, zero capable (MRR-01 scope guard)
  541512-DA01-FL  a deep market where two capable families prove "met"; an empty §9 search; a failed coded-market query

Run:  python3 src/lib/mrr/__fixtures__/regression/build-fixtures.py
Then: UPDATE_MRR_BASELINE=1 npx vitest run src/lib/mrr/regression-baseline
"""
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = 'sam_bulk_extract:SYNTHETIC'


def uei(n):
    return f'SYN{n:09d}'


def firm(n, naics, tier, size, *, state='FL', certs=(), award_count=0, obligated=0, agencies=0, last=None,
         score=None, primary=None):
    status = []
    for c in certs:
        if c in ('8(a)', 'HUBZone'):
            status.append({'program': c, 'status': 'unknown', 'expires_on': None,
                           'note': f'listed in SAM as {c}; no dated SBA record, certification not confirmed here'})
        else:
            status.append({'program': c, 'status': 'not_confirmed', 'expires_on': None,
                           'note': f'listed in SAM as {c}; SBA certification not confirmed here'})
    return {
        'uei': uei(n), 'legalBusinessName': f'Synthetic Firm {n:02d} LLC', 'cageCode': f'S{n:04d}',
        'city': 'Synthetic City', 'samUrl': f'https://sam.gov/entity/{uei(n)}', 'pocName': None, 'state': state,
        'certifications': list(certs), 'certificationsExpired': [], 'certificationStatus': status,
        'primaryNaics': primary or naics, 'registrationStatus': 'Active', 'registrationExpiry': '2027-06-30',
        'totalObligated': obligated, 'awardCount': award_count, 'distinctAgencyCount': agencies,
        'lastActionDate': last, 'score': score if score is not None else {'active_performer': 85, 'capable': 55,
                                                                           'emerging': 30, 'registered_only': 10}[tier],
        'tier': tier, 'sizeStatus': size, 'sizeStatusNaics': naics if size else None, 'sizeStatusSource': SRC,
    }


def depth(naics, businesses, *, eligible, matching, determination, coverage, y, n, e, unknown, caveats):
    counts = {'active_performer': 0, 'capable': 0, 'emerging': 0, 'registered_only': 0}
    for b in businesses:
        counts[b['tier']] += 1
    capable = counts['active_performer'] + counts['capable']
    return {
        'queried': {'naics': naics, 'state': 'FL', 'set_aside': 'Small Business'},
        'market_depth': capable + counts['emerging'], 'capable_depth': capable,
        'rule_of_two_met': True if determination == 'met' else (False if determination == 'not_met' else False),
        'eligible_population': eligible, 'matching_uei_count': matching, 'sample_size': len(businesses),
        'sample_coverage': (matching / eligible) if eligible else 1,
        'capable_in_sample': capable, 'contract_holders_in_sample': capable,
        'capable_contract_holders_in_sample': capable, 'market_depth_in_sample': capable + counts['emerging'],
        'rule_of_two_determination': determination, 'rule_of_two_conclusive': determination != 'undetermined',
        'size_status_coverage': coverage, 'small_status_y': y, 'small_status_n': n, 'small_status_exception': e,
        'small_status_unknown': unknown, 'counts': counts, 'registered_only_count': counts['registered_only'],
        'businesses': businesses, 'data_as_of': '2026-11-01T00:00:00.000Z', 'caveats': caveats,
        '_meta': {'grounded': capable > 0, 'degraded': False, 'market_depth': capable + counts['emerging'],
                  'capable_depth': capable, 'businesses_returned': len(businesses),
                  'businesses_available': len(businesses), 'result_state': 'results'},
    }


def award(i, agency, sub, naics, psc, amount, desc, start='2023-10-01', end='2026-09-30', recipient=None):
    return {
        'awardId': f'SYNAWD{i:05d}', 'recipientName': recipient or f'Synthetic Firm {i % 7 + 1:02d} LLC',
        'awardAmount': amount, 'startDate': start, 'endDate': end, 'agency': agency, 'subAgency': sub,
        'naicsCode': naics, 'pscCode': psc, 'awardType': 'DEFINITIVE CONTRACT', 'description': desc,
        'usaSpendingUrl': f'https://www.usaspending.gov/award/SYNAWD{i:05d}',
    }


def coverage(primary, primary_name, other, other_name, psc, psc_name, total):
    return {
        'coverage': {
            'totalMarket': total, 'coveragePct': 0.8, 'coverageCodes': [primary, other],
            'allNaics': [
                {'code': primary, 'name': primary_name, 'amount': round(total * 0.6), 'pct': 0.6},
                {'code': other, 'name': other_name, 'amount': round(total * 0.2), 'pct': 0.2},
            ],
            'topPsc': {'code': psc, 'name': psc_name},
        },
        '_meta': {'grounded': True, 'degraded': False, 'naics_count': 2, 'total_market': total},
    }


def pricing(naics, desc, category, median):
    return {
        'queried': {'naics': naics},
        'pricing': {
            'laborCategories': [{'category': category, 'recordCount': 40, 'median': median,
                                 'percentile25': round(median * 0.85, 2), 'percentile75': round(median * 1.15, 2),
                                 'min': round(median * 0.6, 2), 'max': round(median * 1.8, 2),
                                 'avg': median, 'nextYearMedian': None}],
            'businessSizeComparison': {'smallBusiness': {'median': round(median * 0.95, 2), 'count': 15,
                                                         'avg': round(median * 0.95, 2)},
                                       'largeBusiness': {'median': round(median * 1.05, 2), 'count': 25,
                                                         'avg': round(median * 1.05, 2)},
                                       'gapPercent': 10},
            'rateDistribution': [], 'priceToWinGuidance': {'aggressiveRate': round(median * 0.85, 2),
                                                           'competitiveRate': median,
                                                           'premiumRate': round(median * 1.15, 2)},
            'topVendors': [], 'naicsCode': naics, 'naicsDescription': desc, 'searchTermsUsed': [category.lower()],
            'totalRecordsAnalyzed': 40, 'queryDate': '2026-11-01',
        },
        '_meta': {'grounded': True, 'degraded': False, 'records_analyzed': 40, 'categories': 1, 'vendors': 0,
                  'from_cache': False},
    }


def goaling(agency):
    return {
        'agency': agency, 'fiscal_year': 2025, 'total_obligated': 1_000_000_000,
        'goals': [{'category': 'Small Business (prime)', 'goal_pct': 23, 'actual_setaside_pct': 21,
                   'gap_pct': -2, 'meets_goal': False}],
        '_meta': {'grounded': True, 'degraded': False, 'fiscal_year': 2025, 'small_business_setaside_share': 21,
                  'meets_small_business_goal': False, 'basis': 'synthetic fixture'},
    }


def idv(n, agency, sub, naics, amount, end, recipient):
    # Live spending_by_award shape for a base IDV: End Date is null (mapped to ''), the ordering end is Last Date
    # to Order, and Award Amount is 0. `amount` is kept in the call sites for reading only.
    return {
        'awardId': f'SYNIDV{n:04d}', 'recipientName': recipient, 'recipientUei': uei(800 + n), 'awardAmount': 0,
        'description': 'SYNTHETIC BASE VEHICLE', 'startDate': '2022-01-01', 'endDate': '', 'lastDateToOrder': end,
        'agency': agency,
        'subAgency': sub, 'naicsCode': naics, 'naicsDescription': '', 'pscCode': '', 'pscDescription': '',
        'recipientState': 'FL', 'popState': 'FL', 'generatedId': f'CONT_IDV_SYNIDV{n:04d}_9700',
        'usaSpendingUrl': f'https://www.usaspending.gov/award/CONT_IDV_SYNIDV{n:04d}_9700',
    }


def idvs(naics, rows, has_next_page=False):
    # Real search_idv_contracts shape. spending_by_award has no total. grounded is true only when
    # the tool returned rows (idv-contracts.ts sets grounded = contracts.length > 0), so an empty
    # page is not a measured zero.
    return {'queried': {'naics': naics}, 'search_type': 'idv_contracts', 'contracts': rows,
            'has_next_page': has_next_page,
            '_meta': {'grounded': len(rows) > 0, 'degraded': False, 'count': len(rows), 'total': None}}


NO_INCUMBENT = {'incumbent': None, '_meta': {'grounded': False, 'degraded': False}}
SAMPLED = ('SAMPLED, NOT EXHAUSTIVE: synthetic fixture.')

CASES = {
    '541330-R425-FL': {
        'input': {
            'title': 'Simulation and training engineering support',
            'agency': 'Department of the Navy',
            'naics': '541330', 'psc': 'R425', 'keyword': 'simulation and training engineering support',
            'description': 'Engineering support for simulation and training systems, including scenario '
                           'development, systems integration and sustainment engineering.',
            'place_of_performance_state': 'FL',
        },
        'tools': {
            'derive_company_keywords': {'keywords': ['simulation', 'training', 'engineering'],
                                        '_meta': {'grounded': True, 'degraded': False}},
            'get_keyword_coverage': coverage('541330', 'Engineering Services', '541715',
                                             'Research and Development in the Physical, Engineering, and Life Sciences',
                                             'R425', 'Support- Professional: Engineering/Technical', 180_000_000),
            'search_past_contracts': {
                'awards': [award(i, 'Department of Defense', 'Department of the Navy', '541330', 'R425',
                                 2_000_000 + i * 150_000, 'SIMULATION AND TRAINING ENGINEERING SUPPORT')
                           for i in range(1, 51)],
                # A full page (the §9 limit is 50) with the search's own total estimate (MRR-02: returned vs matching).
                # spending_by_award has no total. Do not invent one; §9 says "at least N".
                '_meta': {'grounded': True, 'degraded': False, 'count': 50},
            },
            'find_predecessor_award': NO_INCUMBENT,
            'get_solicitation_incumbent': NO_INCUMBENT,
            'assess_market_depth': depth('541330', [
                firm(1, '541330', 'active_performer', 'Y', award_count=14, obligated=9_500_000, agencies=2,
                     last='2026-09-15'),
                firm(2, '541330', 'capable', 'Y', certs=('SDVOSB',), award_count=4, obligated=1_200_000, agencies=1,
                     last='2026-05-01'),
                firm(3, '541330', 'capable', 'Y', award_count=3, obligated=800_000, agencies=1, last='2025-12-01'),
                firm(4, '541330', 'active_performer', 'E', award_count=20, obligated=14_000_000, agencies=3,
                     last='2026-10-01'),
                firm(5, '541330', 'capable', 'E', award_count=5, obligated=2_000_000, agencies=1, last='2026-03-01'),
                firm(6, '541330', 'emerging', 'Y', certs=('WOSB',), award_count=1, obligated=90_000, agencies=1,
                     last='2024-08-01'),
            ], eligible=120, matching=18, determination='met', coverage=0.42, y=300, n=120, e=580, unknown=0,
                caveats=[SAMPLED]),
            'get_sba_goaling_share': goaling('Department of the Navy'),
            'get_pricing_intel': pricing('541330', 'Engineering Services', 'Systems Engineer', 118.5),
            # Two active vehicles and one that already ended (§16 lists only active ones).
            'search_idv_contracts': idvs('541330', [
                idv(1, 'Department of Defense', 'Department of the Navy', '541330', 450_000_000, '2029-09-30',
                    'Synthetic Vehicle Holder A'),
                idv(2, 'Department of Defense', 'Department of the Navy', '541330', 98_000_000, '2027-03-31',
                    'Synthetic Vehicle Holder B'),
                idv(3, 'Department of Defense', 'Department of the Navy', '541330', 20_000_000, '2024-06-30',
                    'Synthetic Vehicle Holder C'),
            ], True),
        },
        'bq': {
            # Coded market (MRR-05): NAICS 541330 + PSC R425, Navy, last three complete FYs.
            'codedMarket': {'obligated': 312_400_000, 'award_count': 188, 'recipients': 41, 'top': [
                {'uei': uei(1), 'name': 'Synthetic Firm 01 LLC', 'obligated': 88_000_000},
                {'uei': uei(4), 'name': 'Synthetic Firm 04 LLC', 'obligated': 51_000_000},
                {'uei': uei(31), 'name': 'Synthetic Firm 31 LLC', 'obligated': 30_500_000},
                {'uei': uei(32), 'name': 'Synthetic Firm 32 LLC', 'obligated': 22_000_000}]},
            'parentEdges': [
            # Firms 2 and 3 roll up to one parent: they count once (parent-deduplicated).
            {'recipient_uei': uei(2), 'parent_uei': uei(900), 'parent_name': 'Synthetic Parent Holdings',
             'award_count': 4, 'as_of': '2026-05-01'},
            {'recipient_uei': uei(3), 'parent_uei': uei(900), 'parent_name': 'Synthetic Parent Holdings',
             'award_count': 3, 'as_of': '2025-12-01'},
        ]},
    },
    '333318-6910-FL': {
        'input': {
            'title': 'Training aids and devices',
            'agency': 'Department of the Army',
            'naics': '333318', 'psc': '6910', 'keyword': 'training aids and devices',
            'description': 'Manufacture and delivery of training aids and devices for individual and collective '
                           'training.',
            'place_of_performance_state': 'FL',
        },
        'tools': {
            'derive_company_keywords': {'keywords': ['training aids', 'devices'],
                                        '_meta': {'grounded': True, 'degraded': False}},
            'get_keyword_coverage': coverage('333318', 'Other Commercial and Service Industry Machinery Manufacturing',
                                             '339999', 'All Other Miscellaneous Manufacturing',
                                             '6910', 'Training Aids', 42_000_000),
            'search_past_contracts': {
                'awards': [
                    award(101, 'Department of Defense', 'Department of the Army', '333318', '6910', 3_400_000,
                          'TRAINING AIDS AND DEVICES'),
                    award(102, 'Department of Defense', 'Department of the Army', '333318', '6910', 1_100_000,
                          'TRAINING DEVICE SPARES'),
                    award(103, 'Department of Defense', 'Department of the Navy', '333318', '6910', 700_000,
                          'TRAINING AIDS'),
                ],
                '_meta': {'grounded': True, 'degraded': False, 'count': 3},
            },
            'find_predecessor_award': NO_INCUMBENT,
            'get_solicitation_incumbent': NO_INCUMBENT,
            'assess_market_depth': depth('333318', [
                # The only small business registered for this manufacturing NAICS in the state is capable and was
                # scored, so the sample is "exhaustive" for FL. Today §12 reads that as "Not met"; the competitive
                # market for manufactured training devices is national, so MRR-01's scope guard must say "not
                # established on this evidence" with the scope in the same sentence.
                firm(10, '333318', 'capable', 'Y', award_count=3, obligated=1_400_000, agencies=1, last='2026-04-01'),
            ], eligible=1, matching=1, determination='not_met', coverage=1, y=1, n=0, e=0, unknown=0,
                caveats=['Synthetic fixture: exhaustive state-scoped sample.']),
            'get_sba_goaling_share': goaling('Department of the Army'),
            'get_pricing_intel': {'queried': {'naics': '333318'}, 'pricing': None,
                                  '_meta': {'grounded': False, 'degraded': False}},
            'search_idv_contracts': idvs('333318', []),
        },
        # Coded market: one dominant recipient (concentration).
        'bq': {'codedMarket': {'obligated': 61_000_000, 'award_count': 12, 'recipients': 3, 'top': [
            {'uei': uei(40), 'name': 'Synthetic Firm 40 LLC', 'obligated': 59_300_000},
            {'uei': uei(10), 'name': 'Synthetic Firm 10 LLC', 'obligated': 1_400_000},
            {'uei': uei(41), 'name': 'Synthetic Firm 41 LLC', 'obligated': 300_000}]},
            'parentEdges': []},
    },
    '541512-DA01-FL': {
        'input': {
            'title': 'Simulation software',
            'agency': 'Department of Defense',
            'naics': '541512', 'psc': 'DA01', 'keyword': 'simulation software',
            'description': 'Development and sustainment of simulation software for training and analysis.',
            'place_of_performance_state': 'FL',
        },
        'tools': {
            'derive_company_keywords': {'keywords': ['simulation', 'software'],
                                        '_meta': {'grounded': True, 'degraded': False}},
            'get_keyword_coverage': coverage('541512', 'Computer Systems Design Services', '541511',
                                             'Custom Computer Programming Services',
                                             'DA01', 'IT and Telecom - Business Application/Application Development',
                                             260_000_000),
            'search_past_contracts': {'awards': [], '_meta': {'grounded': True, 'degraded': False, 'count': 0}},
            'find_predecessor_award': NO_INCUMBENT,
            'get_solicitation_incumbent': NO_INCUMBENT,
            'assess_market_depth': depth('541512', [
                firm(21, '541512', 'active_performer', 'Y', certs=('8(a)',), award_count=30, obligated=22_000_000,
                     agencies=4, last='2026-10-20'),
                firm(22, '541512', 'active_performer', 'Y', award_count=18, obligated=12_000_000, agencies=3,
                     last='2026-09-01'),
                firm(23, '541512', 'capable', 'Y', certs=('SDVOSB',), award_count=6, obligated=2_500_000, agencies=2,
                     last='2026-06-15'),
                firm(24, '541512', 'capable', 'N', award_count=9, obligated=6_000_000, agencies=2, last='2026-08-01'),
                firm(25, '541512', 'emerging', 'Y', award_count=1, obligated=120_000, agencies=1, last='2025-01-10'),
            ], eligible=400, matching=40, determination='met', coverage=0.95, y=380, n=20, e=0, unknown=20,
                caveats=[SAMPLED]),
            'get_sba_goaling_share': goaling('Department of Defense'),
            'get_pricing_intel': pricing('541512', 'Computer Systems Design Services', 'Software Engineer', 104.0),
            'search_idv_contracts': idvs('541512', [
                idv(11, 'Department of Defense', 'Defense Information Systems Agency', '541512', 1_200_000_000,
                    '2030-12-31', 'Synthetic Vehicle Holder D'),
                idv(12, 'Department of Defense', 'Department of the Army', '541512', None, '2028-01-31',
                    'Synthetic Vehicle Holder E'),
            ], False),
        },
        # Coded market (MRR-05): a measured aggregate, like the other two cases. A failed query stays Unknown
        # and is covered by coded-market.unit.test.ts, not by leaving one of the three reports unmeasured.
        'bq': {'codedMarket': {'obligated': 148_000_000, 'award_count': 64, 'recipients': 22, 'top': [
            {'uei': uei(21), 'name': 'Synthetic Firm 21 LLC', 'obligated': 46_000_000},
            {'uei': uei(22), 'name': 'Synthetic Firm 22 LLC', 'obligated': 31_000_000},
            {'uei': uei(24), 'name': 'Synthetic Firm 24 LLC', 'obligated': 18_000_000},
            {'uei': uei(23), 'name': 'Synthetic Firm 23 LLC', 'obligated': 9_000_000}]},
            'parentEdges': []},
    },
}

# Every firm without an explicit parent edge gets an explicit SELF-parent edge (parent_uei == own UEI), the documented
# "independent firm" result; a firm with NO edge is "corporate family unresolved" and never counts.
for case in CASES.values():
    explicit = {e['recipient_uei'] for e in case['bq']['parentEdges']}
    for b in case['tools']['assess_market_depth']['businesses']:
        if b['uei'] not in explicit:
            case['bq']['parentEdges'].append({'recipient_uei': b['uei'], 'parent_uei': b['uei'],
                                              'parent_name': b['legalBusinessName'], 'award_count': b['awardCount'],
                                              'as_of': b['lastActionDate']})

for name, case in CASES.items():
    d = os.path.join(HERE, name)
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, 'input.json'), 'w') as f:
        json.dump(case['input'], f, indent=2, sort_keys=True)
        f.write('\n')
    with open(os.path.join(d, 'tools.json'), 'w') as f:
        json.dump({'tools': case['tools'], 'bq': case['bq']}, f, indent=2, sort_keys=True)
        f.write('\n')
print('wrote', ', '.join(CASES))
