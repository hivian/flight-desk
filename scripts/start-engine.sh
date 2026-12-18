#!/usr/bin/env bash
# The engine as the systemd service runs it (deploy/flight-desk.service): the page built beforehand (npm run build), the
# repository's .env, node from nvm's default version, so that upgrading node needs no change here.
set -euo pipefail
export NVM_DIR="$HOME/.nvm"
. "$NVM_DIR/nvm.sh" --no-use
cd "$(dirname "$0")/.."
exec "$(nvm which default)" --env-file-if-exists=.env engine/src/main.ts
