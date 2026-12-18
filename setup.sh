#!/usr/bin/env bash
# Flight Desk installed from a clone in one go, step by step, each step skipped when already done, so it can be run
# again after a pull: the prerequisites checked, the dependencies installed, the configuration written from its
# template, IB Gateway's two containers up (paper and live), the desk's own Hermes up and
# wired to the desk (its routes and its MCP token), the page built, the engine installed as a user service. Secrets
# are typed without echo and written to files nobody else reads; nothing is printed back. The desk's account is not
# asked here: the page creates it at the first opening, with the broker, the limits and the data keys.
set -euo pipefail
cd "$(dirname "$0")"

say() { printf '\n== %s\n' "$*"; }
ask() {
  local answer
  read -r -p "$1 " answer
  echo "${answer:-${2-}}"
}
ask_secret() {
  local answer
  read -rs -p "$1 " answer
  echo >&2
  printf '%s' "$answer"
}
set_var() { sed -i "s#^$2=.*#$2=$3#" "$1"; }
yes_no() { [[ $(ask "$1 [y/N]" n) =~ ^[yYoO] ]]; }

say "Prerequisites"
command -v node >/dev/null || { echo "Node 24 is needed: nvm install 24 && nvm alias default 24" >&2; exit 1; }
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' || { echo "Node 24 or later is needed (found $(node -v))." >&2; exit 1; }
docker_ok=false
if command -v docker >/dev/null && docker compose version >/dev/null 2>&1; then docker_ok=true; else echo "Docker with its compose plugin is missing: IB Gateway and Hermes will not run; the simulated broker still does."; fi
echo "node $(node -v), docker: $docker_ok"

say "Dependencies"
if [ -d node_modules ]; then echo "node_modules kept (npm install to refresh)."; else npm install; fi

say "Configuration"
if [ -f .env ]; then
  echo ".env kept."
else
  cp .env.template .env
  broker=$(ask "Broker: ibkr (IB Gateway) or fake (simulated)? [ibkr]" ibkr)
  set_var .env DESK_BROKER "$broker"
  [ "$broker" = ibkr ] && set_var .env IBKR_VNC_PASSWORD_FILE "$PWD/gateway/secrets/vnc_password"
  echo ".env written; the optional keys (Alpaca news, Eulerpool fundamentals) go in the page, Settings › Data, or in .env."
fi
broker=$(sed -n 's/^DESK_BROKER=//p' .env)
broker=${broker:-fake}

if [ "$broker" = ibkr ] && $docker_ok; then
  say "IB Gateway (paper and live)"
  mkdir -p gateway/secrets
  chmod 700 gateway/secrets
  if [ ! -f gateway/.env ]; then
    cp gateway/.env.template gateway/.env
    set_var gateway/.env TWS_USERID "$(ask "IBKR login of the paper account (TWS_USERID):")"
  fi
  if [ ! -f gateway/secrets/tws_password ]; then
    (umask 077 && ask_secret "Password of the paper account:" >gateway/secrets/tws_password)
  fi
  if [ ! -f gateway/secrets/vnc_password ]; then
    (umask 077 && ask_secret "Password of the live gateway's window (VNC, eight characters at most):" >gateway/secrets/vnc_password)
  fi
  docker compose -f gateway/docker-compose.yml up -d
fi

if $docker_ok && { [ -f hermes/.env ] || yes_no "Run the desk's own Hermes (AI assistant: needs a model key and a Discord bot of its own)?"; }; then
  say "Hermes"
  if [ ! -f hermes/.env ]; then
    cp hermes/.env.template hermes/.env
    chmod 600 hermes/.env
    set_var hermes/.env ANTHROPIC_API_KEY "$(ask_secret "Anthropic API key:")"
    set_var hermes/.env DISCORD_BOT_TOKEN "$(ask_secret "Discord bot token:")"
    set_var hermes/.env DISCORD_ALLOWED_USERS "$(ask "Discord user ids allowed to talk to it (comma-separated):")"
    set_var hermes/.env DISCORD_HOME_CHANNEL "$(ask "Discord channel id it posts in:")"
    set_var hermes/.env FLIGHT_DESK_MCP_TOKEN "$(node -e 'console.log(require("node:crypto").randomBytes(32).toString("base64url"))')"
  fi
  # The routes created print their secret once: taken here for the desk.
  hermes_out=$(hermes/setup.sh | tee /dev/stderr)
  secret_of() { awk -v name="$1" '$0 ~ "Created webhook subscription: " name "$" { found = 1 } found && /Secret:/ { print $2; exit }' <<<"$hermes_out"; }
  port=$(sed -n 's/^HERMES_WEBHOOK_PORT=//p' hermes/.env)
  port=${port:-8645}
  subnet=$(sed -n 's/^HERMES_SUBNET=//p' hermes/.env)
  mcp_host=$(sed 's#\(.*\)/.*#\1#;s#\.0$#.1#' <<<"${subnet:-172.30.0.0/24}")
  args=(--mcp-host "$mcp_host" --mcp-port 8652)
  # A route on its own profile (prompts/routes/<name>.md, `profile:`) answers under /p/<profile>/.
  for pair in "alerts flight-desk" "reviews flight-desk-coach" "analyses flight-desk-analyst" "trader flight-desk-trader"; do
    set -- $pair
    secret=$(secret_of "$2")
    profile=$(sed -n 's/^profile: *//p' "hermes/prompts/routes/$2.md" | head -1)
    args+=("--$1" "http://127.0.0.1:${port}/${profile:+p/$profile/}webhooks/$2")
    [ -n "$secret" ] && args+=("$secret")
  done
  sed -n 's/^FLIGHT_DESK_MCP_TOKEN=//p' hermes/.env | tr -d '\n' | npm run -s set-hermes -- "${args[@]}"
  echo "The desk reads Hermes' settings at its next start (Réglages › Hermes shows them)."
fi

say "Page"
npm run build

say "Service"
if command -v systemctl >/dev/null && systemctl --user show-environment >/dev/null 2>&1; then
  mkdir -p ~/.config/systemd/user
  sed "s#%h/Documents/flight-desk#$PWD#g" deploy/flight-desk.service >~/.config/systemd/user/flight-desk.service
  systemctl --user daemon-reload
  systemctl --user enable --now flight-desk
  loginctl enable-linger "$USER" 2>/dev/null || echo "loginctl enable-linger $USER failed: the service stops with your session."
  systemctl --user restart flight-desk
  echo "Service flight-desk installed and started (journalctl --user -u flight-desk -f)."
  started=true
else
  echo "No systemd user session: start the desk with npm start."
  started=false
fi

say "Done"
echo "The desk: http://127.0.0.1:8650."
if [ -f data/desk-auth.json ]; then
  echo "Log in with the desk's password (npm run set-password to change it)."
elif $started; then
  # The engine opens the account's creation for a quarter of an hour after its start.
  echo "Open it before $(date -d '+15 min' +%H:%M) to create the desk's account; it then walks you through the broker,"
  echo "your risk limits and the data keys. Missed it: systemctl --user restart flight-desk, and open it again."
else
  echo "Open it within 15 minutes of npm start to create the desk's account."
fi
echo "The live account opens from the account menu (top right): log in to IBKR in the gateway window, then confirm on"
echo "IBKR Mobile."

