#!/bin/zsh
set -euo pipefail

PROJECT_DIR="${0:A:h:h}"
cd "$PROJECT_DIR"

if [[ ! -x .venv/bin/python || ! -f frontend/dist/index.html ]]; then
  echo "ARCade Hoops is not set up yet. Run ./scripts/setup.sh first."
  exit 1
fi

if [[ ! -x shot-evaluator/.venv/bin/python || ! -f shot-evaluator/frontend/dist/index.html ]]; then
  echo "The Shot Evaluator needs setup. Run ./scripts/setup.sh to enable it." >&2
  exec .venv/bin/python -m backend
fi

ARC_PORT=7889 ./shot-evaluator/scripts/start.sh &
shot_evaluator_pid=$!
.venv/bin/python -m backend &
arcade_pid=$!

trap 'kill "$shot_evaluator_pid" "$arcade_pid" 2>/dev/null || true; wait 2>/dev/null || true' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

wait "$arcade_pid"
