#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if command -v node >/dev/null 2>&1; then
  exec node server.mjs "$@"
elif command -v nix-shell >/dev/null 2>&1; then
  exec nix-shell --run "node server.mjs $*"
else
  echo "Node.js が見つかりません。Node.js 18以上をインストールするか nix-shell を使用してください。" >&2
  exit 1
fi
