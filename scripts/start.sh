#!/bin/zsh
set -euo pipefail

PROJECT_DIR="${0:A:h:h}"
cd "$PROJECT_DIR"

if [[ ! -x .venv/bin/python || ! -f frontend/dist/index.html ]]; then
  echo "ARCade Hoops is not set up yet. Run ./scripts/setup.sh first."
  exit 1
fi

if [[ ! -x shot-evaluator/.venv/bin/python ]]; then
  echo "Using ARCade's built-in analysis engine. Run ./scripts/setup.sh to enable the original evaluator." >&2
  exec .venv/bin/python -m backend
fi

socket_dir=$(mktemp -d /tmp/arc-shot.XXXXXX)
export ARC_SHOT_EVALUATOR_SOCKET="$socket_dir/worker.sock"
(
  cd shot-evaluator
  exec .venv/bin/python -m uvicorn backend.api.app:app --uds "$ARC_SHOT_EVALUATOR_SOCKET"
) &
shot_evaluator_pid=$!

cleanup() {
  kill "$shot_evaluator_pid" ${arcade_pid:+"$arcade_pid"} 2>/dev/null || true
  wait 2>/dev/null || true
  rm -f "$ARC_SHOT_EVALUATOR_SOCKET"
  rmdir "$socket_dir"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

for ((attempt = 0; attempt < 200; attempt++)); do
  [[ -S "$ARC_SHOT_EVALUATOR_SOCKET" ]] && break
  kill -0 "$shot_evaluator_pid" 2>/dev/null || break
  sleep 0.1
done
if [[ ! -S "$ARC_SHOT_EVALUATOR_SOCKET" ]]; then
  echo "The original Shot Evaluator did not start. Run ./scripts/setup.sh and try again." >&2
  exit 1
fi

.venv/bin/python -m backend &
arcade_pid=$!
wait "$arcade_pid"
