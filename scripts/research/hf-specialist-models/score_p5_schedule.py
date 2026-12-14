"""P5 Part A schedule scorer (frozen plan docs/research/hf-specialist-models/p5-plan.md).

For each sampled schedule page and each item the price sheet places on it, checks five fields in an
extractor's text for that page: item number, quantity, NSN, delivery identification, base price.
Truth = the price-sheet row (xlsx), already confirmed against the page image. A field counts only if
it appears inside that item's own block (text from "Item: NNNN" to the next "Item:").

Usage: score_p5_schedule.py --truth xlsx-items.json --pages-map pages.json --text NAME=DIR_OR_JSON ...
  DIR: per-page files sched-NNN.md; JSON: {"<page>": text} (pdf-parse per-page text).
"""
import argparse, json, re
from pathlib import Path

PAGES = {28: ['0440', '0441'], 29: ['0464'], 32: ['0541', '0597'], 89: ['0131', '0330'],
         116: ['0350', '0503'], 132: ['0067'], 199: ['0053'], 203: ['0445', '0486'], 204: ['0582'],
         239: ['0546', '0007']}


# Page wins over the price sheet (p5-plan.md). Read from the page images on 2026-12-14:
# - item 0503 (page 116) and item 0007 (page 239) run past the page bottom: only the fields printed on
#   the page are scored there; the rest are on the next page.
# - item 0582 (page 204): the page prints Base-Price 2.393700; the price sheet says 2.3297.
ON_PAGE = {'0503': ('item', 'qty', 'base'), '0007': ('item',)}
PAGE_OVERRIDE = {'0582': {'base': 2.3937}}
FIELDS = ('item', 'qty', 'nsn', 'delivery_id', 'base')


def norm(s):
    s = s.replace('&amp;', '&').replace('\\_', '_')
    return re.sub(r'\s+', ' ', s)


def blocks(text):
    t = norm(text)
    out = {}
    for m in re.finditer(r'Item:\s*(\d{4})(.*?)(?=Item:\s*\d{4}|$)', t):
        out.setdefault(m.group(1), m.group(2))
    return out


def fields(item, row, blk):
    """Per field: 'right', 'missing' (not in the item's block) or 'wrong' (a different value is)."""
    row = {**row, **PAGE_OVERRIDE.get(item, {})}
    want = ON_PAGE.get(item, FIELDS)
    out = {}
    if blk is None:
        return {f: 'missing' for f in want}
    out['item'] = 'right'
    if 'qty' in want:
        m = re.search(r'Quantity:\s*([0-9,.]+)', blk)
        out['qty'] = 'missing' if not m else ('right' if m.group(1).rstrip('.') == f"{row['qty']:,.3f}" else 'wrong')
    if 'nsn' in want:
        m = re.search(r'\b(\d{4})-(\d{9})\b', blk)
        out['nsn'] = 'missing' if not m else ('right' if int(m.group(2)) == int(row['nsn']) else 'wrong')
    if 'delivery_id' in want:
        m = re.search(r'\)\s*([A-Z0-9]+)\s*-', blk)
        out['delivery_id'] = 'missing' if not m else ('right' if m.group(1) == str(row['tsw']) else 'wrong')
    if 'base' in want:
        m = re.search(r'Base-Price:\s*([0-9.]+)', blk)
        out['base'] = 'missing' if not m else ('right' if abs(float(m.group(1)) - row['base']) < 5e-7 else 'wrong')
    return out


def load(spec):
    name, src = spec.split('=', 1)
    p = Path(src)
    if p.is_dir():
        return name, {pg: (p / f'sched-{pg:03d}.md').read_text() for pg in PAGES if (p / f'sched-{pg:03d}.md').exists()}
    d = json.loads(p.read_text())
    return name, {pg: d[str(pg)] for pg in PAGES}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--truth', required=True)
    ap.add_argument('--text', action='append', required=True)
    ap.add_argument('--out')
    a = ap.parse_args()
    truth = json.loads(Path(a.truth).read_text())
    res = {}
    for spec in a.text:
        name, texts = load(spec)
        rows, right, total, wrong = [], 0, 0, 0
        for pg, items in PAGES.items():
            b = blocks(texts[pg]) if pg in texts else None
            for it in items:
                f = fields(it, truth[it][0], None if b is None else b.get(it))
                rows.append({'page': pg, 'item_no': it, 'page_missing': pg not in texts, **f})
                right += sum(v == 'right' for v in f.values()); wrong += sum(v == 'wrong' for v in f.values())
                total += len(f)
        res[name] = {'right': right, 'wrong': wrong, 'total': total, 'accuracy': round(right / total, 4), 'rows': rows}
        print(f"{name}: {right}/{total} item fields right ({right / total:.1%}), {wrong} wrong values")
        for r in rows:
            bad = [f"{k}={r[k]}" for k in FIELDS if k in r and r[k] != 'right']
            if bad:
                print(f"  p{r['page']} item {r['item_no']}: {', '.join(bad)}")
    if a.out:
        Path(a.out).write_text(json.dumps(res, indent=1))


if __name__ == '__main__':
    main()
