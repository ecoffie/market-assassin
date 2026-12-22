"""Tests for comparison.py (Study 5 comparison plan v2). Fixed dates, no network.
  python3 -m unittest test_comparison"""
import datetime as dt, importlib.util, os, unittest

HERE = os.path.dirname(os.path.abspath(__file__))


def _load(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, name + '.py'))
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m


c = _load('comparison')
ed = _load('end_dates')
F = dt.date(2024, 5, 20)


def row(action, end, mod='0'):
    return {'action_date': action, 'modification_number': mod, 'period_of_performance_current_end_date': end,
            'action_type_code': ''}


class Outcome(unittest.TestCase):
    def test_rule(self):
        self.assertEqual(c.kept_from('extension', 2.0, False), 'kept')
        self.assertEqual(c.kept_from('option', 6.0, False), 'kept')
        self.assertEqual(c.kept_from('option', 12.0, False), 'not_kept')
        self.assertEqual(c.kept_from('no', None, True), 'kept')
        self.assertEqual(c.kept_from('no', None, False), 'not_kept')

    def test_unknown_is_never_not_kept(self):
        self.assertEqual(c.kept_from('no', None, None), 'unknown')        # bridge search failed
        self.assertEqual(c.kept_from('unknown', None, False), 'unknown')  # history download failed
        self.assertEqual(c.kept_from('option', 12.0, None), 'unknown')


class Protested(unittest.TestCase):
    def test_reproduces_published_16_of_33(self):
        p = c.load_protested()
        self.assertEqual((len(p), sum(x['outcome'] == 'kept' for x in p)), (33, 16))


class Matching(unittest.TestCase):
    P = {'gid': 'CONT_AWD_X', 'recipient': 'Acme Corp.', 'filing': F}

    def test_names(self):
        self.assertEqual(c.norm_name('Acme Corp.'), c.norm_name('ACME, INC.'))
        self.assertNotEqual(c.norm_name('Acme Solutions'), c.norm_name('Beta Solutions'))

    def test_prefilter(self):
        base = {'generated_internal_id': 'G1', 'Recipient Name': 'Beta LLC', 'Start Date': '2022-01-01', 'End Date': '2024-09-30'}
        self.assertEqual(c.prefilter(base, self.P, set()), '')
        self.assertTrue(c.prefilter(dict(base, **{'Recipient Name': 'ACME INC'}), self.P, set()))
        self.assertTrue(c.prefilter(base, self.P, {c.norm_name('Beta LLC')}))
        self.assertTrue(c.prefilter(dict(base, **{'End Date': '2024-01-01'}), self.P, set()))
        self.assertTrue(c.prefilter(dict(base, **{'generated_internal_id': 'CONT_AWD_X'}), self.P, set()))

    def test_eligible_uses_end_in_force_on_the_filing_date(self):
        tx = sorted([row('2022-01-01', '2024-06-30'), row('2024-08-01', '2025-06-30', '1')], key=ed.tx_order)
        # end in force on the filing date is 2024-06-30 (the later move is after filing and must not count)
        self.assertEqual(c.eligible(tx, F, dt.date(2024, 7, 15), 90, ed), (True, dt.date(2024, 6, 30)))
        self.assertEqual(c.eligible(tx, F, dt.date(2025, 1, 1), 90, ed)[0], False)
        ended = sorted([row('2022-01-01', '2024-03-31')], key=ed.tx_order)
        self.assertEqual(c.eligible(ended, F, dt.date(2024, 4, 15), 90, ed)[0], False)

    def test_order_is_seeded_and_stable(self):
        self.assertEqual(c.order_key('G1', 'B-1'), c.order_key('G1', 'B-1'))
        self.assertNotEqual(c.order_key('G1', 'B-1'), c.order_key('G1', 'B-2'))


class Bootstrap(unittest.TestCase):
    def test_deterministic_and_centered(self):
        sets = [(1, [0, 0, 1])] * 10 + [(0, [0, 1, 0])] * 10
        a, b2 = c.bootstrap(sets, b=2000), c.bootstrap(sets, b=2000)
        self.assertEqual(a, b2)
        self.assertEqual(a[0], round(100 * (0.5 - 20 / 60), 1))
        self.assertLess(a[1], a[0]); self.assertGreater(a[2], a[0])


if __name__ == '__main__':
    unittest.main()
