"""Unit tests for outcome_v2.py (plan-v2.md rules). Fixed dates, no network.  python3 -m unittest test_outcome_v2"""
import datetime as dt, importlib.util, os, unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('o2', os.path.join(HERE, 'outcome_v2.py'))
o2 = importlib.util.module_from_spec(spec); spec.loader.exec_module(o2)
Q = dt.date(2025, 6, 30)


def row(action, end, mod='0', field='period_of_performance_current_end_date', atype=''):
    x = {'action_date': action, 'modification_number': mod, 'action_type_code': atype,
         'period_of_performance_current_end_date': '', 'ordering_period_end_date': ''}
    x[field] = end
    return x


class Outcomes(unittest.TestCase):
    def j(self, tx):
        return o2.judge(tx, Q)[0]

    def test_already_running(self):
        self.assertEqual(self.j([row('2024-01-01', '2026-01-31')]), 'already_running_past_plan')

    def test_ran_to_plan(self):
        self.assertEqual(self.j([row('2024-01-01', '2025-06-30')]), 'ran_to_plan')

    def test_kept_on_option(self):
        v, kind, e = o2.judge([row('2024-01-01', '2025-06-30'), row('2025-07-15', '2026-06-30', '1', atype='G')], Q)
        self.assertEqual((v, kind, e['move_is_option']), ('kept_on', 'contract', 'yes'))
        self.assertEqual(e['months_past_plan'], 12.0)

    def test_move_must_beat_e(self):
        # E is Q+60; a post-Q mod that leaves the end unchanged is not a move
        self.assertEqual(self.j([row('2024-01-01', '2025-08-29'), row('2025-07-15', '2025-08-29', '1')]), 'ran_to_plan')

    def test_move_must_be_30_days_past_q(self):
        self.assertEqual(self.j([row('2024-01-01', '2025-06-01'), row('2025-07-15', '2025-07-20', '1')]), 'ran_to_plan')

    def test_move_end_before_own_action_skipped(self):
        self.assertEqual(self.j([row('2024-01-01', '2025-06-30'), row('2026-03-01', '2025-12-31', '1')]), 'ran_to_plan')

    def test_ended_then_extended_small_move_is_ended_before(self):
        # E < Q-90, extended after Q to a date <= Q+30: not a qualifying move (review 1 gap)
        self.assertEqual(self.j([row('2024-01-01', '2025-01-31'), row('2025-07-10', '2025-07-25', '1')]), 'ended_before_plan')

    def test_ended_then_extended(self):
        self.assertEqual(self.j([row('2024-01-01', '2025-01-31'), row('2025-09-01', '2026-03-31', '1')]), 'ended_then_extended')

    def test_last_in_order_not_largest(self):
        # a later modification shortens the end: the shorter one is in force
        self.assertEqual(self.j([row('2024-01-01', '2026-12-31', '1'), row('2024-01-01', '2025-06-30', '2')]), 'ran_to_plan')

    def test_mod_number_numeric(self):
        self.assertEqual(self.j([row('2024-01-01', '2025-06-30', 'P00010'), row('2024-01-01', '2026-12-31', 'P00009')]),
                         'ran_to_plan')

    def test_vehicle_uses_ordering_period(self):
        v, kind, _ = o2.judge([row('2020-01-01', '2025-07-31', field='ordering_period_end_date')], Q)
        self.assertEqual((v, kind), ('ran_to_plan', 'vehicle'))

    def test_never_mixes_fields(self):
        tx = [row('2020-01-01', '2024-01-31'), row('2020-01-01', '2030-01-01', '1', field='ordering_period_end_date')]
        self.assertEqual(o2.judge(tx, Q)[:2], ('ended_before_plan', 'contract'))

    def test_no_end_date(self):
        self.assertEqual(o2.judge([row('2020-01-01', '')], Q)[:2], ('unknown', 'no_end_date'))

    def test_started_after_q(self):
        self.assertEqual(self.j([row('2025-08-01', '2026-08-01')]), 'unknown')


class Finding(unittest.TestCase):
    def setUp(self):
        o2._lookups = {}

    def test_placeholder(self):
        for n in ('PCARD', 'XYZCREDITCARD123', 'FBI', 'NAVSUP'):
            self.assertEqual(o2.find(n, lambda x: self.fail('looked up'))[0], 'placeholder')
        self.assertFalse(o2.is_placeholder('GS35F142BA'))

    def test_split_tail_shortest_first(self):
        n = 'N0017819D8844N0001421F3000'
        hits = {'N0001421F3000': ['gid1']}
        self.assertEqual(o2.find(n, lambda x: hits.get(x, [])), ('found', 'gid1', 'N0001421F3000', 'split_tail'))

    def test_split_ambiguous_stops(self):
        n = 'N0017819D8844N0001421F3000'
        calls = []
        def s(x):
            calls.append(x); return ['a', 'b'] if x == 'N0001421F3000' else []
        self.assertEqual(o2.find(n, s)[0], 'ambiguous')
        self.assertEqual(calls[-1], 'N0001421F3000')

    def test_split_head(self):
        n = '75H71221F80018GS07F001GA'
        hits = {'75H71221F80018': ['g']}
        self.assertEqual(o2.find(n, lambda x: hits.get(x, [])), ('found', 'g', '75H71221F80018', 'split_head'))

    def test_lookup_error_stops_at_once(self):
        self.enterContext(mock.patch.object(o2.time, 'sleep', lambda s: None))
        calls = []
        def s(x):
            calls.append(x); raise RuntimeError('503')
        self.assertEqual(o2.find('N0017819D8844N0001421F3000', s)[0], 'lookup_failed')
        self.assertEqual(len(calls), 3)  # 3 tries on the as-given number, then stop

    def test_not_found(self):
        self.assertEqual(o2.find('N0017819D8844N0001421F3000', lambda x: [])[0], 'not_found')


class History(unittest.TestCase):
    def test_empty_history_retried_and_concurrent_same_number_serialized(self):
        import tempfile, threading
        self.enterContext(mock.patch.object(o2.time, 'sleep', lambda s: None))
        self.enterContext(mock.patch.object(o2.v1, 'CACHE', tempfile.mkdtemp()))
        calls, active, worst = [], [0], [0]
        def fake(number, gid):
            active[0] += 1; worst[0] = max(worst[0], active[0])
            calls.append(number)
            out = [] if len(calls) == 1 else [{'action_date': '2024-01-01'}]
            active[0] -= 1
            return out
        self.enterContext(mock.patch.object(o2.v1, 'history', fake))
        res = []
        ts = [threading.Thread(target=lambda: res.append(o2.history('N1', 'g'))) for _ in range(4)]
        [t.start() for t in ts]; [t.join() for t in ts]
        self.assertTrue(all(res))  # the empty first read was retried, never returned as a success
        self.assertEqual(worst[0], 1)  # never two at once for the same number

    def test_all_empty_is_failure(self):
        sleeps = []
        self.enterContext(mock.patch.object(o2.time, 'sleep', sleeps.append))
        self.enterContext(mock.patch.object(o2.v1, 'history', lambda n, g: []))
        self.assertIsNone(o2.history('N2', 'g'))
        self.assertEqual(sleeps, [30, 30])  # 3 tries, no wait after the last


class Report(unittest.TestCase):
    def test_tiers(self):
        self.assertEqual(o2.rate(5, 29)['tier'], 'counts_only'); self.assertNotIn('pct', o2.rate(5, 29))
        self.assertEqual(o2.rate(5, 30)['tier'], 'small_sample'); self.assertIn('wilson95', o2.rate(5, 30))
        self.assertEqual(o2.rate(5, 100)['tier'], 'full_sample')
        self.assertIsNone(o2.median([1.0] * 9)['median']); self.assertEqual(o2.median([1.0] * 10)['median'], 1.0)


if __name__ == '__main__':
    unittest.main()
