"""Python port of src/lib/evals/incumbent/retention.ts summarize() (AUC, seeded bootstrap 95% range, Brier skill).

Same Mann-Whitney AUC (ties count half), same seededRandom (sha256 -> uint32 LE -> mulberry32), same 1000-draw
bootstrap and percentile picks, same Brier skill against the scored set's own keep rate, p = 0.5 for a missing answer.
Checked by reproducing the archived T4 baseline summary exactly (see run_p1_tabpfn.py --check-port).
"""
import hashlib


def auc(scores, labels):
    pos = sum(1 for y in labels if y)
    neg = len(labels) - pos
    if not pos or not neg:
        return None
    allv = sorted(zip(scores, labels), key=lambda t: t[0])
    rank_sum, i = 0.0, 0
    while i < len(allv):
        j = i
        while j < len(allv) and allv[j][0] == allv[i][0]:
            j += 1
        avg = (i + j + 1) / 2
        rank_sum += sum(avg for k in range(i, j) if allv[k][1])
        i = j
    return (rank_sum - pos * (pos + 1) / 2) / (pos * neg)


def _i32(x):
    x &= 0xFFFFFFFF
    return x - 0x100000000 if x & 0x80000000 else x


def _imul(a, b):
    return _i32((a & 0xFFFFFFFF) * (b & 0xFFFFFFFF))


def seeded_random(seed):
    a = [_i32(int.from_bytes(hashlib.sha256(seed.encode()).digest()[:4], 'little'))]

    def rand():
        a[0] = _i32(a[0] + 0x6D2B79F5)
        x = a[0]
        t = _imul(x ^ ((x & 0xFFFFFFFF) >> 15), 1 | x)
        t = _i32(_i32(t + _imul(t ^ ((t & 0xFFFFFFFF) >> 7), 61 | t)) ^ t)
        return ((t ^ ((t & 0xFFFFFFFF) >> 14)) & 0xFFFFFFFF) / 4294967296
    return rand


def summarize(system, variant, rows, bootstrap=1000, seed=None):
    n = len(rows)
    y = [r['kept'] for r in rows]
    p = [0.5 if r.get('p_keep') is None else r['p_keep'] for r in rows]
    rate = sum(y) / n
    brier = sum((v - (1 if y[i] else 0)) ** 2 for i, v in enumerate(p)) / n
    brier_base = sum((rate - (1 if k else 0)) ** 2 for k in y) / n
    a = auc(p, y)
    lo = hi = None
    if a is not None and bootstrap > 0:
        rand = seeded_random(seed or f'{system}|{variant}')
        vals = []
        for _ in range(bootstrap):
            idx = [int(rand() * n) for _ in range(n)]
            v = auc([p[i] for i in idx], [y[i] for i in idx])
            if v is not None:
                vals.append(v)
        vals.sort()
        import math
        lo = vals[int(len(vals) * 0.025)]
        hi = vals[math.ceil(len(vals) * 0.975) - 1]
    return {'system': system, 'variant': variant, 'cases': n, 'answered': sum(1 for r in rows if r.get('p_keep') is not None),
            'keep_rate': rate, 'auc': a, 'auc_lo': lo, 'auc_hi': hi, 'brier': brier, 'brier_base': brier_base,
            'brier_skill': 1 - brier / brier_base if brier_base > 0 else None,
            'accuracy': sum(1 for i, v in enumerate(p) if (v >= 0.5) == y[i]) / n}
