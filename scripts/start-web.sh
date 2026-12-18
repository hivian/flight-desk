#!/usr/bin/env bash
# The dev interface as its systemd service runs it (deploy/flight-desk-web.service): Vite on 127.0.0.1:5180, relaying
# /api to the engine; node from nvm's default version, as for the engine.
set -euo pipefail
export NVM_DIR="$HOME/.nvm"
. "$NVM_DIR/nvm.sh" --no-use
cd "$(dirname "$0")/.."
exec "$(nvm which default)" node_modules/vite/bin/vite.js
