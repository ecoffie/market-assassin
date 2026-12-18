"""P4d data: the archived T7 + pilot answers that used tools, with the by-question build / held-back split.

Same answer set as P4 (agy's run_p4_checkers.collect_records): completed answers, judge labels from the pooled grades,
evidence = the tool results of that answer, own = the question (+ the attached capability statement where the
question had one). Only answers with at least one tool call are kept (P4: 369 T7 + 18 pilot).

Split (fixed before any checker code was written, 2026-12-15):
  * by QUESTION, never by answer, so no question's names can leak from build into held-back;
  * held-back questions = the 2 of the 7 T7 questions with the lowest sha256("p4d-heldout:" + id) -> B2, B3;
  * every harness-pilot answer is held-back too.
The held-back rows are written to their own file. Checker development reads only the build file.

    python p4d_data.py --out-dir DIR      # writes DIR/build.jsonl, DIR/heldback.jsonl, prints counts
"""
import argparse, hashlib, json
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
FIX = REPO / 'tests/fixtures/claude-mcp-baseline'
T7 = REPO / 'docs/benchmarks/runs/2026-12-11/ask-mindy-mcp-arm'
PILOT = REPO / 'docs/benchmarks/runs/2026-12-11/harness-pilot'
SALT, N_HELD = 'p4d-heldout:', 2


def heldback_questions(ids):
    return set(sorted(ids, key=lambda p: hashlib.sha256((SALT + p).encode()).hexdigest())[:N_HELD])


def collect(run_dir, grades_file, source):
    prompts = {p['id']: p for p in json.loads((FIX / 'prompts.json').read_text())['prompts']}
    attach = (FIX / 'files/larkspur-capability-statement.txt').read_text()
    out = []
    for block in json.loads(grades_file.read_text())['results']:
        pid, run = block['prompt'], str(block['run'])
        p = prompts.get(pid, {})
        question = p.get('prompt') or p.get('question') or ''
        for system, s in block['systems'].items():
            if s.get('failed'):
                continue
            f = run_dir / system / f'{pid}.r{run}.json'
            if not f.exists():
                continue
            t = json.loads(f.read_text())
            if not (t.get('answer') or '').strip() or t.get('error') or not t.get('tool_calls'):
                continue
            out.append({
                'key': f'{source}:{system}/{pid}.r{run}', 'source': source, 'system': system, 'prompt_id': pid,
                'question': question, 'attachments': attach if p.get('attachments') else '',
                'answer': t['answer'],
                'calls': [{'tool': c.get('tool', ''), 'result_excerpt': c.get('result_excerpt') or ''} for c in t['tool_calls']],
                'judge_invented': s.get('invented') or [],
            })
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out-dir', required=True)
    a = ap.parse_args()
    t7 = collect(T7, T7 / 'grades-pooled-22-setups.json', 't7')
    pilot = collect(PILOT, PILOT / 'grades-pooled.json', 'pilot')
    held_q = heldback_questions(sorted({r['prompt_id'] for r in t7}))
    build = [r for r in t7 if r['prompt_id'] not in held_q]
    held = [r for r in t7 if r['prompt_id'] in held_q] + pilot
    d = Path(a.out_dir)
    d.mkdir(parents=True, exist_ok=True)
    for name, rows in (('build', build), ('heldback', held)):
        with open(d / f'{name}.jsonl', 'w') as fh:
            for r in rows:
                fh.write(json.dumps(r, ensure_ascii=False) + '\n')
        print(name, len(rows), 'invented', sum(1 for r in rows if r['judge_invented']))
    print('held-back questions', sorted(held_q))


if __name__ == '__main__':
    main()
