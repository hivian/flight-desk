#!/usr/bin/env bash
# Flight Desk installed from a clone in one go, step by step, each step skipped when already done, so it can be run
# again after a pull: the prerequisites checked, the dependencies installed, the configuration written from its
# template, IB Gateway's two containers up (paper and live), the desk's own Hermes up and
# wired to the desk (its routes, its MCP token, its API key for the voice), the voice's two speech servers, the page built, the engine installed as a user service. Secrets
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
# A variable of an env file set, its line added when the file has none.
# A variable of an env file, its value written as given: & and # mean nothing to sed's replacement once escaped.
set_var() { local value; value=$(printf '%s' "$3" | sed 's/[\\&#]/\\&/g'); grep -q "^$2=" "$1" || echo "$2=" >>"$1"; sed -i "s#^$2=.*#$2=$value#" "$1"; }
yes_no() { [[ $(ask "$1 [y/N]" n) =~ ^[yYoO] ]]; }
random_key() { node -e 'console.log(require("node:crypto").randomBytes(32).toString("base64url"))'; }

say "Prerequisites"
command -v node >/dev/null || { echo "Node 24 is needed: nvm install 24 && nvm alias default 24" >&2; exit 1; }
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' || { echo "Node 24 or later is needed (found $(node -v))." >&2; exit 1; }
docker_ok=false
if command -v docker >/dev/null && docker compose version >/dev/null 2>&1; then docker_ok=true; else echo "Docker with its compose plugin is missing: IB Gateway and Hermes will not run; the Simulation still does, with Alpaca's free keys."; fi
echo "node $(node -v), docker: $docker_ok"

say "Dependencies"
if [ -d node_modules ]; then echo "node_modules kept (npm install to refresh)."; else npm install; fi

say "Configuration"
if [ -f .env ]; then
  echo ".env kept."
else
  cp .env.template .env
  chmod 600 .env
  [[ $(ask "IB Gateway for your IBKR paper and live accounts? [Y/n]" y) =~ ^[yYoO] ]] && set_var .env IBKR_VNC_PASSWORD_FILE "$PWD/gateway/secrets/vnc_password"
  echo ".env written; the optional keys (Alpaca: the Simulation and the news; Eulerpool: fundamentals) go in the page, Settings › Data, or in .env."
fi
# IB Gateway wanted: its window's password file is set.
gateway=false
grep -q '^IBKR_VNC_PASSWORD_FILE=.' .env && gateway=true

if $gateway && $docker_ok; then
  say "IB Gateway (paper and live)"
  mkdir -p gateway/secrets
  chmod 700 gateway/secrets
  if [ ! -f gateway/.env ]; then
    cp gateway/.env.template gateway/.env
    set_var gateway/.env TWS_USERID "$(ask "IBKR login of the paper account (TWS_USERID):")"
    # The gateways' clock is the desk's zone: the engine reads their log stamps in it.
    set_var gateway/.env TZ "$(node --env-file-if-exists=.env --input-type=module -e "console.log((await import('./shared/time.ts')).deskTimeZone)")"
  fi
  if [ ! -f gateway/secrets/tws_password ]; then
    (umask 077 && ask_secret "Password of the paper account:" >gateway/secrets/tws_password)
  fi
  if [ ! -f gateway/secrets/vnc_password ]; then
    (umask 077 && ask_secret "Password of the live gateway's window (VNC, eight characters at most):" >gateway/secrets/vnc_password)
  fi
  docker compose -f gateway/docker-compose.yml up -d
fi

if $docker_ok && { [ -f hermes/.env ] || yes_no "Run the desk's own Hermes (AI assistant: needs an API key, Anthropic's or another provider's)?"; }; then
  say "Hermes"
  if [ ! -f hermes/.env ]; then
    cp hermes/.env.template hermes/.env
    chmod 600 hermes/.env
    echo "Hermes is tuned and tried on Claude (anthropic). It also runs on openai-api, openai-codex (your ChatGPT account),"
    echo "openrouter, deepseek, xai… or custom: any OpenAI-format server, such as Ollama. All of them: docs/HERMES.md."
    model_provider=$(ask "Model provider? [anthropic]" anthropic)
    if [ "$model_provider" = anthropic ]; then
      set_var hermes/.env ANTHROPIC_API_KEY "$(ask_secret "Anthropic API key:")"
    else
      set_var hermes/.env HERMES_PROVIDER "$model_provider"
      set_var hermes/.env HERMES_MODEL "$(ask "Model, as $model_provider names it:")"
      set_var hermes/.env HERMES_PROVIDER_KEY "$(ask_secret "Its API key (empty: an account to sign in with, or a server without one):")"
      case "$model_provider" in
        custom | lmstudio | azure-foundry) set_var hermes/.env HERMES_PROVIDER_URL "$(ask "The server's address (Ollama on this machine: http://host.docker.internal:11434/v1):")" ;;
      esac
    fi
    # Discord is optional: everything Hermes posts there is also in the desk. Added later in hermes/.env, then ./setup.sh.
    if yes_no "Should Hermes also post on Discord (a bot of its own, made in Discord's developer portal)?"; then
      set_var hermes/.env DISCORD_BOT_TOKEN "$(ask_secret "Discord bot token:")"
      set_var hermes/.env DISCORD_ALLOWED_USERS "$(ask "Discord user ids allowed to talk to it (comma-separated):")"
      set_var hermes/.env DISCORD_HOME_CHANNEL "$(ask "Discord channel id it posts in:")"
    fi
    set_var hermes/.env FLIGHT_DESK_MCP_TOKEN "$(random_key)"
    # The voice at the desk (Cmd+E): two speech servers on this machine, unless some already answer on their ports.
    if (exec 3<>/dev/tcp/127.0.0.1/10300) 2>/dev/null && (exec 3<>/dev/tcp/127.0.0.1/10200) 2>/dev/null; then
      echo "Speech servers already answer on 10300 and 10200: the voice at the desk uses them."
    elif yes_no "Run the voice at the desk (Cmd+E): speech recognition and Hermes' voice on this machine, about 4 GB of memory?"; then
      set_var hermes/.env COMPOSE_PROFILES voice
      language=$(ask "Language of Hermes' voice, the desk's: en or fr? [en]" en)
      set_var hermes/.env VOICE_LANGUAGE "$([ "$language" = fr ] && echo fr || echo en)"
    fi
  fi
  # The key of Hermes' API, which the voice at the desk talks to: made once, and given to the desk.
  if [ -z "$(sed -n 's/^HERMES_API_KEY=//p' hermes/.env)" ]; then
    set_var hermes/.env HERMES_API_KEY "$(random_key)"
  fi
  [ -z "$(sed -n 's/^HERMES_API_KEY=//p' .env)" ] && set_var .env HERMES_API_KEY "$(sed -n 's/^HERMES_API_KEY=//p' hermes/.env)"
  # The voice Hermes speaks with: the speech server loads the one of hermes/.env, the desk asks it for the same.
  voice_name=$(sed -n 's/^VOICE_NAME=//p' hermes/.env)
  [ -n "$voice_name" ] && set_var .env VOICE_NAME "$voice_name"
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
  echo "The desk reads Hermes' settings at its next start (Settings › Hermes shows them)."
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
else
  echo "No systemd user session: start the desk with npm start."
fi

say "Done"
echo "The desk: http://127.0.0.1:8650."
if [ -f data/desk-auth.json ]; then
  echo "Log in with the desk's password (npm run set-password to change it)."
else
  # The first to open a desk without its account creates it: open it before exposing it to anyone else.
  echo "Open it now to create the desk's account; it then walks you through Alpaca's keys, the broker, your risk limits and the data keys."
fi
echo "The live account opens from the account menu (top right): log in to IBKR in the gateway window, then confirm on"
echo "IBKR Mobile."

