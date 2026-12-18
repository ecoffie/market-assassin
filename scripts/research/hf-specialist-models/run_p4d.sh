#!/usr/bin/env bash
# P4d runner: data split -> Mindy code check (bar) -> our checker (code steps) -> small model on leftovers.
#   bash run_p4d.sh build|heldback OUT_DIR [PYTHON]
# PYTHON needs gliner (urchade/gliner_large-v2.1 is pinned in p4d_leftovers.py). Settings are frozen in p4d-plan.md.
set -euo pipefail
SPLIT=$1; OUT=$2; PY=${3:-python3}
HERE=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$OUT/tmp"
python3 "$HERE/p4d_data.py" --out-dir "$OUT/tmp"
npx tsx "$HERE/p4d_baseline.mts" "$OUT/tmp/$SPLIT.jsonl" "$OUT/tmp/baseline.json" | tee "$OUT/baseline-summary.json"
npx tsx "$HERE/p4d_checker.mts" "$OUT/tmp/$SPLIT.jsonl" "$OUT/tmp/checker.json" --off salutation | tee "$OUT/checker-code-summary.json"
P4D_THRESH=0.3 "$PY" -I "$HERE/p4d_leftovers.py" "$OUT/tmp/checker.json" "$OUT/tmp/final.json" | grep '^{' | tee "$OUT/checker-final-summary.json"
