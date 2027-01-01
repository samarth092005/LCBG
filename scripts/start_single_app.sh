#!/usr/bin/env bash
set -euo pipefail

export ENGINE_URL="${ENGINE_URL:-http://127.0.0.1:8001}"
export PYTHONPATH="${PYTHONPATH:-$PWD}"

echo "[single-app] Starting Python engine on 127.0.0.1:8001..."
python -m lcbg_engine.http_service --host 127.0.0.1 --port 8001 &
ENGINE_PID=$!

trap 'kill $ENGINE_PID 2>/dev/null || true' EXIT INT TERM

for i in $(seq 1 20); do
  if python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8001/health', timeout=1)" 2>/dev/null; then
    echo "[single-app] Python engine healthy on :8001"
    break
  fi
  sleep 0.5
done

echo "[single-app] Starting NestJS API + static React UI on :${PORT:-3000}..."
exec node dist/src/main.js
