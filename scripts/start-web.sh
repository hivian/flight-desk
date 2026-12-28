#!/usr/bin/env bash
# The page as its systemd service serves it (deploy/flight-desk-web.service): the files of the last build on
# 127.0.0.1:5180, /api relayed to the engine; node from nvm's default version, as for the engine. Not the development
# server (npm run web): it loads the page again whenever a phone cut its link, the trader's typing lost with it.
set -euo pipefail
export NVM_DIR="$HOME/.nvm"
. "$NVM_DIR/nvm.sh" --no-use
cd "$(dirname "$0")/.."
exec "$(nvm which default)" node_modules/vite/bin/vite.js preview --port 5180
