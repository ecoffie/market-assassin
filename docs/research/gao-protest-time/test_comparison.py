"""Tests for comparison.py (Study 5 plan v3). Fixed dates, no network.  python3 -m unittest test_comparison"""
import csv, datetime as dt, importlib.util, os, unittest

HERE = os.path.dirname(os.path.abspath(__file__))


def _load(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, name + '.py'))
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m


c, ed = _load('comparison'), _load('end_dates')
F = dt.date(2024, 5, 20)
C = {'piid': 'X', 'award_id': 'G', 'start': '2024-05-20'}


def row(action, end, mod='0', atype=''):
    return {'action_date': action, 'modification_number': mod, 'period_of_performance_current_end_date': end, 'action_type_code': atype}


def new(name='Beta LLC', start='2024-07-01', desc='BRIDGE CONTRACT', gid='N', sub='Army'):
    return {'generated_internal_id': gid, 'Recipient Name': name, 'Start Date': start, 'Description': desc, 'Awarding Sub Agency': sub}


def api(*pages):
    """A fake search: each page is a list of rows, or None for a failed call."""
    def call(m, p, json):
        i = json['page'] - 1
        return None if pages[i] is None else {'results': pages[i], 'page_metadata': {'hasNext': i + 1 < len(pages)}}
    return call


class Outcome(unittest.TestCase):
    def test_rule(self):
        for args, want in [(('extension', 9.0, None), 'kept'), (('option', 6.0, False), 'kept'), (('option', 6.1, False), 'not_kept'),
                           (('option', 12.0, True), 'kept'), (('no', None, True), 'kept'), (('no', None, False), 'not_kept')]:
            self.assertEqual(c.kept_from(*args), want, args)

    def test_unknown_is_never_not_kept(self):
        for args in [('no', None, None), ('option', 12.0, None), ('option', None, False), ('unknown', None, False), ('typo', None, False)]:
            self.assertEqual(c.kept_from(*args), 'unknown', args)


class Sides(unittest.TestCase):
    def test_protested_rebuilds_16_of_33(self):
        p = c.load_protested()
        self.assertEqual((len(p), sum(x['outcome'] == 'kept' for x in p)), (33, 16))

    def test_frozen_controls(self):
        r = c.rows_of('controls.csv')
        self.assertEqual((len(r), sum(x['status'] == 'ok' for x in r)), (37, 36))
        self.assertTrue(all(x['award_id'] and c.d(x['start']) for x in r))
        self.assertFalse({x['award_id'] for x in r} & {x['award_id'] for x in c.load_protested()})

    def test_recheck_found_no_missed_bridge(self):
        r = c.rows_of('protested_bridges.csv')
        self.assertEqual((len(r), {x['bridge_found'] for x in r}), (17, {'no'}))

    def test_control_judged_from_the_signing_date(self):
        def j(tx, bridge=False):
            return c.judge_control(C, tx and sorted(tx, key=ed.tx_order), bridge, ed)
        base = row('2022-01-01', '2024-06-30')
        self.assertEqual(j([base, row('2024-06-20', '2024-09-30', '1', 'C')])['outcome'], 'kept')
        self.assertEqual(j([base, row('2024-05-20', '2024-09-30', '1', 'G')])['outcome'], 'kept')       # same-day option, 3 months
        self.assertEqual(j([base, row('2024-06-20', '2025-06-30', '1', 'G')])['outcome'], 'not_kept')   # option year
        self.assertEqual(j([base])['outcome'], 'not_kept')
        self.assertEqual(j([base], None)['outcome'], 'unknown')
        self.assertEqual(j(None)['outcome'], 'unknown')
        self.assertEqual(j([row('2022-01-01', '2024-05-20')])['outcome'], 'not_kept')                   # ends that day: running
        self.assertEqual(j([row('2022-01-01', '2024-05-19')])['outcome'], 'ended_before')
        self.assertEqual(j([row('2022-01-01', '2024-12-31'), row('2024-02-01', '2024-05-01', '1')])['outcome'], 'ended_before')


class Names(unittest.TestCase):
    def test_legal_forms(self):
        for a, b in [('Acme, L.L.C.', 'ACME LLC'), ('Acme Incorporated', 'Acme Inc.'), ('Acme Corp. d/b/a Zed', 'ACME CORPORATION'),
                     ('Acme Corp. d.b.a. Zed', 'ACME CORPORATION'), ('Acme, LC', 'Acme')]:
            self.assertEqual(c.norm_name(a), c.norm_name(b))
        self.assertEqual(c.norm_name('L-3 Communications'), 'l 3 communications')
        self.assertNotEqual(c.norm_name('Acme Solutions'), c.norm_name('Beta Solutions'))

    def test_gao_captions(self):
        self.assertEqual(c.case_names('Acme, Inc.; Beta LLC--Reconsideration'), {'acme', 'beta'})
        self.assertEqual(c.case_names('Development InfoStructure, LLC--d/b/a Devis'), {'development infostructure', 'devis'})
        self.assertEqual(c.case_names('Acme Corp. d.b.a. Zed--Costs'), {'acme', 'zed'})

    def test_protest_window(self):
        r = lambda s: {'Published Date': s}
        self.assertTrue(c.near(r('Aug 20, 2024'), F)); self.assertTrue(c.near(r(''), F))
        self.assertFalse(c.near(r('May 19, 2024'), F)); self.assertFalse(c.near(r('Jun 1, 2025'), F))


class Bridge(unittest.TestCase):
    def go(self, *pages):
        return c.bridge_award('Beta, Inc.', 'Army', 'OLD', F, api(*pages))

    def test_needs_same_firm_agency_dates_wording(self):
        self.assertIs(self.go([new()]), True)
        for bad in (new(name='Beta Solutions LLC'), new(sub='Navy'), new(start='2024-05-01'), new(start='2026-01-01'), new(desc='IT support'), new(gid='OLD')):
            self.assertIs(self.go([bad]), False, bad)

    def test_failure_is_unknown_and_later_pages_are_read(self):
        self.assertIsNone(self.go(None))
        self.assertIs(self.go([new(desc='IT')], [new()]), True)
        self.assertIsNone(self.go([new(desc='IT')], None))
        self.assertIsNone(self.go(*[[new(desc='IT')]] * 11))   # cut off: cannot say no

    def test_sends_subagency_filter_and_handles_malformed_response(self):
        seen = []

        def spy(m, p, json):
            seen.append(json['filters'])
            return {'results': [{}], 'page_metadata': {'hasNext': False}}

        self.assertIs(c.bridge_award('Beta, Inc.', 'Army', 'OLD', F, spy), False)
        self.assertEqual(seen[0].get('agencies'), [{'type': 'awarding', 'tier': 'subtier', 'name': 'Army'}])
        self.assertIsNone(c.bridge_award('Beta, Inc.', 'Army', 'OLD', F, lambda m, p, json: {}))


class Stats(unittest.TestCase):
    def test_newcombe_published_example(self):
        # Newcombe 1998, 56/70 vs 48/80, method 10: 0.0524 to 0.3339
        self.assertEqual(c.newcombe(56, 70, 48, 80), (20.0, 5.2, 33.4))

    def test_summary_counts_and_bounds(self):
        mk = lambda g, o, n, days=10, t='definitive': [{'group': g, 'outcome': o, 'days_left': str(days), 'type': t}] * n
        s = c.summarize(mk('protested', 'kept', 16) + mk('protested', 'not_kept', 17, 200, 'order') + mk('lost_no_known_protest', 'kept', 5)
                        + mk('lost_no_known_protest', 'not_kept', 15) + mk('lost_no_known_protest', 'unknown', 2) + mk('lost_no_known_protest', 'ended_before', 3))
        self.assertEqual((s['all']['protested'], s['all']['control']), ([16, 33, 0], [5, 20, 2]))
        self.assertEqual(s['90 days or less left']['protested'], [16, 16, 0])
        self.assertLess(s['all']['if_unknown_all_kept_or_none'][0][0], s['all']['if_unknown_all_kept_or_none'][1][0])

    def test_claim_rule(self):
        def cl(k2, n2, u2=0, k1=16, n1=33):
            r = [{'group': 'protested', 'outcome': o, 'days_left': '10', 'type': 'order'} for o in ['kept'] * k1 + ['not_kept'] * (n1 - k1)]
            r += [{'group': 'lost_no_known_protest', 'outcome': o, 'days_left': '10', 'type': 'definitive'} for o in ['kept'] * k2 + ['not_kept'] * (n2 - k2) + ['unknown'] * u2]
            return c.claim(c.summarize(r)['all'])[:9]
        self.assertEqual(cl(3, 35), 'the share'); self.assertEqual(cl(14, 35), 'no differ')
        self.assertEqual(cl(3, 19), 'too few d'); self.assertEqual(cl(3, 25, 9), 'too few d')
        self.assertEqual(cl(5, 30, 7), 'no differ')   # clear only if the unknowns are ignored


if __name__ == '__main__':
    unittest.main()
