"""Tests for potential_end_check.py. No network.  python3 -m unittest test_potential_end_check"""
import importlib.util, os, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('pe', os.path.join(HERE, 'potential_end_check.py'))
pe = importlib.util.module_from_spec(spec); spec.loader.exec_module(pe)


def r(n, end):
    return {'looked_up': n, 'period_of_performance_potential_end_date': end}


class Count(unittest.TestCase):
    def test_claim_false_when_field_kept_and_changes(self):
        c = pe.count([r('A', '2025-01-01'), r('A', '2026-01-01'), r('B', ''), r('B', ''), r('C', '2025-05-05')])
        self.assertEqual((c['awards'], c['awards_with_potential_end'], c['awards_where_it_changes']), (3, 2, 1))

    def test_claim_true_shape_counts_zero(self):
        # what the corrected claim would look like: no award keeps the field per modification
        c = pe.count([r('A', ''), r('A', ''), r('B', '')])
        self.assertEqual((c['awards_with_potential_end'], c['awards_where_it_changes']), (0, 0))

    def test_committed_extract_reproduces_published_counts(self):
        rows = pe.read_extract()
        c = pe.count(rows)
        self.assertEqual((c['awards'], c['awards_with_potential_end'], c['awards_where_it_changes'], c['transactions']),
                         (324, 194, 104, 5007))
        self.assertEqual({r['looked_up'] for r in rows}, set(pe.awards()))


if __name__ == '__main__':
    unittest.main()
