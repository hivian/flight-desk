#!/usr/bin/env bash
# The desk's Hermes, up and in line with prompts/: the configuration seeded into ./data on the first start, the
# skills of prompts/skills copied in, the container started, then each webhook route of prompts/routes and each
# scheduled job of prompts/jobs created or updated from its file. Run it after any change there. A route
# prints its URL and its secret the once it is created: the desk's Settings › Hermes view takes them (setup.sh at the
# project's root does it for you).
# Run by Docker Compose instead (docker-compose.yml at the project's root, service hermes-setup, HERMES_SECRETS set):
# the same steps inside Hermes' image, against its data, with no docker command; the keys come from the secrets folder
# the desk shares (the model's key and Discord given in its page), the routes' secrets too.
set -euo pipefail
cd "$(dirname "$0")"

in_container=false
secret() { [ -s "$HERMES_SECRETS/$1" ] && tr -d '\n' <"$HERMES_SECRETS/$1" || true; }
if [ -n "${HERMES_SECRETS:-}" ]; then
  in_container=true
  ANTHROPIC_API_KEY=$(secret anthropic_api_key)
  HERMES_PROVIDER=$(secret model_provider)
  HERMES_PROVIDER_KEY=$(secret model_key)
  HERMES_PROVIDER_URL=$(secret model_url)
  HERMES_MODEL=$(secret model_name)
  FLIGHT_DESK_MCP_TOKEN=$(secret mcp_token)
  HERMES_API_KEY=$(secret hermes_api_key)
  DISCORD_BOT_TOKEN=$(secret discord_bot_token)
  DISCORD_ALLOWED_USERS=$(secret discord_allowed_users)
  DISCORD_HOME_CHANNEL=$(secret discord_home_channel)
  FLIGHT_DESK_MCP_URL="${FLIGHT_DESK_MCP_URL:-http://desk:8652/mcp}"
  export ANTHROPIC_API_KEY FLIGHT_DESK_MCP_TOKEN FLIGHT_DESK_MCP_URL HERMES_API_KEY DISCORD_BOT_TOKEN DISCORD_ALLOWED_USERS DISCORD_HOME_CHANNEL
elif [ ! -f .env ]; then
  echo "Copy .env.template to .env and fill it in first (the model's key, the desk's MCP token; Discord if you want it)." >&2
  exit 1
else
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi
port="${HERMES_WEBHOOK_PORT:-8645}"
# What Hermes runs on: Anthropic, each task on its own Claude model, unless HERMES_PROVIDER names another provider of
# Hermes' own; every task then runs on HERMES_MODEL (HERMES_MODEL_<PROFILE> for one of its own).
provider="${HERMES_PROVIDER:-anthropic}"
if [ "$provider" != anthropic ] && [ -z "${HERMES_MODEL:-}" ]; then
  echo "HERMES_PROVIDER is $provider: give the model too, HERMES_MODEL, as $provider names it." >&2
  exit 1
fi

# ./data belongs to Hermes' own account (PUID), not to the trader's: what lands in it goes through a throwaway
# container of the same image, as root, then is handed to that account. The configuration is seeded on the first
# start. The skills are copied, not mounted: mounted, their folders would belong to root and block Hermes' own skills
# from landing beside them. A route profile keeps its own skills folder: the same skills land there, or it would run
# on the copy made at its birth.
if $in_container; then
  # Docker Compose runs this at every start of the desk, several minutes of it: nothing to do when what it reads is what
  # the last full run read (the project's files, the keys, Hermes' own version). The sum alone is kept, never a key.
  applied=/opt/data/.flight-desk-applied
  inputs=$({ cat "$0" config.yaml /opt/hermes/install-stamp.json 2>/dev/null; find prompts -type f | sort | xargs cat
    for file in "$HERMES_SECRETS"/{anthropic_api_key,model_*,mcp_token,hermes_api_key,discord_*,route_*}; do echo "$file"; cat "$file" 2>/dev/null; done
    env | grep -E '^(HERMES|FLIGHT_DESK)_' | sort; } | sha256sum)
  [ "$(cat "$applied" 2>/dev/null)" = "$inputs" ] && { echo "Hermes is set up already, nothing changed."; exit 0; }
  rm -f "$applied"
  # Hermes' own start wrote its default configuration: ours replaces it once, as the seed does before a first start.
  [ -f /opt/data/.flight-desk-seeded ] || { cp config.yaml /opt/data/config.yaml && touch /opt/data/.flight-desk-seeded && echo "Configuration seeded."; }
  for home in /opt/data /opt/data/profiles/*; do
    [ -d "$home" ] || continue
    mkdir -p "$home/skills/trading" && cp -r prompts/skills/. "$home/skills/trading/"
  done
  # The keys, in Hermes' own secret store (its data's .env), which its configuration reads; one taken off, its line goes.
  for var in ANTHROPIC_API_KEY FLIGHT_DESK_MCP_TOKEN FLIGHT_DESK_MCP_URL DISCORD_BOT_TOKEN DISCORD_ALLOWED_USERS DISCORD_HOME_CHANNEL; do
    touch /opt/data/.env
    grep -v "^$var=" /opt/data/.env >/opt/data/.env.next || true
    [ -n "${!var}" ] && printf '%s=%s\n' "$var" "${!var}" >>/opt/data/.env.next
    mv /opt/data/.env.next /opt/data/.env
    chmod 600 /opt/data/.env
  done
  hermes() { command hermes "$@"; }
  in_hermes() { sh "$@"; }
else
mkdir -p data
docker compose run --rm --no-deps -T -u 0 --entrypoint sh \
  -v "$PWD/config.yaml:/seed/config.yaml:ro" -v "$PWD/prompts/skills:/seed/skills:ro" hermes -c '
  [ -f /opt/data/config.yaml ] || { cp /seed/config.yaml /opt/data/config.yaml; echo "Configuration seeded into data/config.yaml."; }
  for home in /opt/data /opt/data/profiles/*; do
    [ -d "$home" ] || continue
    mkdir -p "$home/skills/trading" && cp -r /seed/skills/. "$home/skills/trading/"
  done
  chown -R "$PUID:$PGID" /opt/data
  echo "Skills applied: $(ls /seed/skills | tr "\n" " ")$([ -d /opt/data/profiles ] && echo "(and to the profiles: $(ls /opt/data/profiles | tr "\n" " "))")"'

docker compose up -d
hermes() { docker compose exec -T hermes hermes "$@"; }
in_hermes() { docker compose exec -T hermes sh "$@"; }
for _ in $(seq 1 20); do
  if hermes cron status >/dev/null 2>&1; then break; fi
  sleep 3
done
fi

# A variable of a profile's own secret store (profiles/<name>/.env; no name: the main one's), replaced if there. exec
# runs as root: the file stays Hermes', owner and mode as its folder has them. Under Docker Compose this is Hermes'
# account already, with nothing to hand over.
profile_env() {
  in_hermes -c 'f=/opt/data/${1:+profiles/$1/}.env; o=$(stat -c %u:%g "$(dirname "$f")"); grep -v "^$2=" "$f" > "$f.next" 2>/dev/null; printf "%s=%s\n" "$2" "$3" >> "$f.next"; mv "$f.next" "$f"; [ "$(id -u)" != 0 ] || chown "$o" "$f"; chmod 600 "$f"' sh "$1" "$2" "$3"
}

# The variable the provider's key goes in, as Hermes knows it; empty: no key, an account to sign in with. A provider
# Hermes does not know stops here.
provider_key_var() {
  case "$provider" in
    anthropic) echo ANTHROPIC_API_KEY ;;
    openrouter) echo OPENROUTER_API_KEY ;;
    custom) echo HERMES_PROVIDER_KEY ;;
    *) in_hermes -c '/opt/hermes/.venv/bin/python -c "
import sys
from hermes_cli.auth import PROVIDER_REGISTRY
known = PROVIDER_REGISTRY.get(sys.argv[1])
sys.exit(1) if known is None else print(*known.api_key_env_vars[:1])" "$1"' sh "$provider" ;;
  esac
}
key_var=$(provider_key_var) || { echo "Hermes knows no provider « $provider » (HERMES_PROVIDER): hermes model lists them." >&2; exit 1; }
default_model=$(sed -n 's/^  default: "\(.*\)"$/\1/p' config.yaml)
helper_model=$(sed -n 's/^    model: //p' config.yaml | head -1)
restart=false
# The provider set on a profile (its name; empty: the main one), with its key, its address and Hermes' helper models
# (compression, review): the same provider's, its main model unless it is Anthropic. Nothing to do on the provider it has.
use_provider() {
  local name="$1" at=() task
  [ -n "$name" ] && at=(-p "$name")
  if [ -n "$key_var" ] && [ "$key_var" != ANTHROPIC_API_KEY ]; then profile_env "$name" "$key_var" "${HERMES_PROVIDER_KEY:-}"; fi
  if [ "$(hermes "${at[@]}" config get model.provider 2>/dev/null || true)" = "$provider" ]; then
    [ "$provider" = anthropic ] && return
    [ "$(hermes "${at[@]}" config get model.base_url 2>/dev/null || true)" = "${HERMES_PROVIDER_URL:-}" ] && return
  fi
  restart=true
  hermes "${at[@]}" config set model.provider "$provider" >/dev/null
  if [ -n "${HERMES_PROVIDER_URL:-}" ] && [ "$provider" != anthropic ]; then
    hermes "${at[@]}" config set model.base_url "$HERMES_PROVIDER_URL" >/dev/null
  else
    hermes "${at[@]}" config unset model.base_url >/dev/null 2>&1 || true
  fi
  if [ "$provider" = custom ]; then
    hermes "${at[@]}" config set model.api_key '${HERMES_PROVIDER_KEY}' >/dev/null
  else
    hermes "${at[@]}" config unset model.api_key >/dev/null 2>&1 || true
  fi
  for task in compression background_review; do
    hermes "${at[@]}" config set "auxiliary.$task.provider" "$([ "$provider" = anthropic ] && echo anthropic || echo auto)" >/dev/null
    hermes "${at[@]}" config set "auxiliary.$task.model" "$([ "$provider" = anthropic ] && echo "$helper_model")" >/dev/null
  done
  [ -z "$name" ] && [ "$provider" = anthropic ] && [ -z "${HERMES_MODEL:-}" ] && hermes config set model.default "$default_model" >/dev/null
  echo "Model provider${name:+ of profile $name}: $provider."
}

# A prompt file: `key: value` header lines, a blank line, the text. `header FILE KEY` and `body FILE`.
header() { awk -v key="$2" 'NF == 0 { exit } index($0, key ":") == 1 { sub("^" key ": *", ""); print; exit }' "$1"; }
body() { awk 'found { print; next } NF == 0 { found = 1 }' "$1" | sed -e :a -e '/^\n*$/{$d;N;ba' -e '}'; }
# Discord is optional: without its bot and its channel in .env, what would go there stays with Hermes, a route's answer in
# his log, a job's in his files (everything is also recorded in the desk). Filled in later, the next run turns Discord on
# and sends the routes and jobs there.
discord=false
[ -n "${DISCORD_BOT_TOKEN:-}" ] && [ -n "${DISCORD_HOME_CHANNEL:-}" ] && discord=true
# Where a job's answer goes: `local`, not `log`, which is a route's word; Hermes blocks a job sent to `log` (24 Dec. 2026).
target() { [ "$1" = discord ] && { $discord && echo "discord:${DISCORD_HOME_CHANNEL}" || echo local; } || echo "$1"; }

# A route on its own model runs as a profile of its own: cloned from the main one (config, skills), given the model key
# and the desk's MCP variables the main one reads from the container's environment, set on that model. Created once;
# the model is set again at each run, so a change in the route file lands.
# The OpenAI-format API of every profile (/p/<profile>/v1/...) rides the default profile's api_server listener: bound
# to the container's interfaces, so the Home Assistant container reaches it over the flight-desk network, and the engine
# on the host's loopback (127.0.0.1:8642, published there alone; a profile's key is required).
hermes config set platforms.api_server.extra.host 0.0.0.0 >/dev/null
use_provider ""
# The main profile's model (scheduled jobs, coaching, the lab), config.yaml's Opus unless HERMES_MODEL says otherwise.
[ -n "${HERMES_MODEL:-}" ] && hermes config set model.default "$HERMES_MODEL" >/dev/null
# The gateway reads its platforms and its keys at start: restarted when Discord is turned on or off, or the provider set.
if [ "$(hermes config get platforms.discord.enabled 2>/dev/null | tr 'A-Z' 'a-z')" != "$discord" ]; then
  hermes config set platforms.discord.enabled "$discord" >/dev/null
  restart=true
  echo "Discord: $($discord && echo on || echo "off (DISCORD_BOT_TOKEN and DISCORD_HOME_CHANNEL of .env: fill them in, then run this again)")."
fi
if $restart && ! $in_container; then
  docker compose restart hermes >/dev/null
  for _ in $(seq 1 20); do
    if hermes cron status >/dev/null 2>&1; then break; fi
    sleep 3
  done
fi
profiles=$(hermes profile list 2>/dev/null || true)

ensure_profile() {
  local name="$1" model="$2" reasoning="$3" api_key_env="$4" homeassistant="$5"
  # Your own model or effort for a profile, the route file untouched: HERMES_MODEL_<PROFILE> and
  # HERMES_REASONING_<PROFILE> in .env (HERMES_MODEL_ANALYST=claude-sonnet-5-5 makes the analyses cheaper). The route
  # files name Claude models: on another provider, HERMES_MODEL stands for them.
  local own_model="HERMES_MODEL_${name^^}" own_reasoning="HERMES_REASONING_${name^^}"
  [ "$provider" != anthropic ] && model="$HERMES_MODEL"
  model="${!own_model:-$model}"
  reasoning="${!own_reasoning:-$reasoning}"
  if ! grep -qE "(^|[^a-z])$name([^a-z]|\$)" <<<"$profiles"; then
    hermes profile create "$name" --clone --description "Flight Desk route profile on $model" >/dev/null
    echo "  profile $name: created on $model."
  fi
  # The model's key and the desk's MCP variables, which the main profile reads from its environment, set again at each
  # run: a key given after the profile's birth (in the desk's page, under Docker Compose) reaches it too.
  for var in ANTHROPIC_API_KEY ANTHROPIC_TOKEN FLIGHT_DESK_MCP_URL FLIGHT_DESK_MCP_TOKEN; do
    [ -n "${!var:-}" ] && profile_env "$name" "$var" "${!var}"
  done
  use_provider "$name"
  # Its own MCP connection to the desk, under its own name: adopting the main profile's shared one does not survive
  # the engine's restart for the profile (the analyst ran without a single desk tool, 1 Dec. 2026); its own reconnects.
  if [ "$(hermes -p "$name" config get mcp_servers.flight-desk.url 2>/dev/null)" != "" ]; then
    hermes -p "$name" config set "mcp_servers.flight-desk-$name.url" '${FLIGHT_DESK_MCP_URL}' >/dev/null
    hermes -p "$name" config set "mcp_servers.flight-desk-$name.headers.Authorization" 'Bearer ${FLIGHT_DESK_MCP_TOKEN}' >/dev/null
    hermes -p "$name" config unset mcp_servers.flight-desk >/dev/null
    echo "  profile $name: its own MCP connection to the desk (flight-desk-$name)."
  fi
  # The desk's tools loaded with the session, not behind Hermes' tool search: its bridge (tool_search, tool_describe,
  # tool_call) cost three model calls of an analysis's nine (28 Nov. 2026). Cached with the prefix after the first run.
  hermes -p "$name" config set tools.tool_search.enabled off >/dev/null
  [ -n "$model" ] && hermes -p "$name" config set model.default "$model" >/dev/null
  # The reasoning effort of its runs (none … xhigh, max, ultra), when the route file sets one. `none` goes in as false:
  # Hermes stores the word as an empty setting, and then reasons at its default (23 Dec. 2026).
  [ "$reasoning" = none ] && reasoning=false
  [ -n "$reasoning" ] && hermes -p "$name" config set agent.reasoning_effort "$reasoning" --force >/dev/null
  # The profile's own voice: prompts/profiles/<name>.md as its SOUL.md, the identity Hermes puts first in its system prompt
  # (there is no config key for it: `agent.system_prompt` is saved and never read, 6 Dec. 2026). Written again at each run.
  # Your own version of it, <name>.local.md (never committed: your house, your wording), wins over the project's.
  soul="prompts/profiles/$name.md"
  [ -f "prompts/profiles/$name.local.md" ] && soul="prompts/profiles/$name.local.md"
  if [ -f "$soul" ]; then
    in_hermes -c 'f=/opt/data/profiles/$1/SOUL.md; o=$(stat -c %u:%g "$(dirname "$f")"); cat > "$f.next"; mv "$f.next" "$f"; chown "$o" "$f"' sh "$name" < "$soul"
    hermes -p "$name" config unset agent.system_prompt >/dev/null 2>&1 || true
  fi
  # Its hooks: prompts/hooks, Hermes' own code run at the end of each of the profile's runs.
  tar -C prompts/hooks -cf - . | in_hermes -c 'd=/opt/data/profiles/$1/hooks; o=$(stat -c %u:%g "$(dirname "$d")"); mkdir -p "$d" && tar -C "$d" --no-same-owner -xf - && { [ "$(id -u)" != 0 ] || chown -R "$o" "$d"; }' sh "$name"
  # The route file's `api_key_env`: the profile answers OpenAI-format chats too, at /p/<name>/v1/chat/completions on the
  # default profile's api_server listener (port 8642, published on the host's loopback alone), which checks the default
  # profile's key: that variable's value in .env, set on the default profile here (its config wins over its own .env).
  if [ -n "$api_key_env" ]; then
    eval api_key=\$$api_key_env
    if [ -n "$api_key" ]; then
      hermes config set platforms.api_server.extra.key "$api_key" >/dev/null
      # A named profile's expected key is API_SERVER_KEY of its own secret store, never its config.
      profile_env "$name" API_SERVER_KEY "$api_key"
    fi
    unset api_key
    hermes -p "$name" config set platforms.api_server.enabled true >/dev/null
    hermes -p "$name" config set platforms.api_server.extra.model_name "flight-desk-$name" >/dev/null
    hermes -p "$name" config unset platforms.api_server.extra.port >/dev/null 2>&1 || true
    echo "  profile $name: OpenAI-format API at /p/$name/v1 on the default listener (key: $api_key_env of .env)."
  fi
  # The route file's `homeassistant: yes`: the house through Home Assistant's MCP server (its Assist API: the entities
  # exposed to Assist, the lights first), with the token of a plain Home Assistant user, HOMEASSISTANT_TOKEN of .env.
  # Home Assistant is on this compose's flight-desk network, by its container name.
  if [ "$homeassistant" = yes ]; then
    if [ -n "${HOMEASSISTANT_TOKEN:-}" ]; then
      profile_env "$name" HOMEASSISTANT_TOKEN "$HOMEASSISTANT_TOKEN"
      hermes -p "$name" config set mcp_servers.homeassistant.url http://homeassistant:8123/api/mcp >/dev/null
      hermes -p "$name" config set mcp_servers.homeassistant.headers.Authorization 'Bearer ${HOMEASSISTANT_TOKEN}' >/dev/null
      echo "  profile $name: Home Assistant's MCP server (the house)."
    else
      echo "  profile $name: no HOMEASSISTANT_TOKEN in .env, the house left out."
    fi
  fi
  # The profile's webhook platform, on the one multiplexed port: its routes answer under /p/<name>/.
  hermes -p "$name" config set platforms.webhook.enabled true >/dev/null
  hermes -p "$name" config set platforms.webhook.extra.port 8644 >/dev/null
}

echo
echo "Routes (the engine posts to http://127.0.0.1:${port}/webhooks/<name>, or /p/<profile>/webhooks/<name> for a route on its own profile):"
routes=$(hermes webhook list 2>/dev/null || true)
for file in prompts/routes/*.md; do
  name=$(basename "$file" .md)
  # `off: yes`: a feature the desk does not offer now; a route already made stays, nothing posts to it.
  if [ "$(header "$file" off)" = yes ]; then
    echo "  $name: off."
    continue
  fi
  deliver=$(header "$file" deliver)
  # A route delivered as written has nowhere else to go than Discord (Hermes refuses --deliver-only to its log): left
  # out without Discord, made on the run after it is set. The desk keeps its alert route off meanwhile.
  if [ "$(header "$file" direct)" = yes ] && [ "$deliver" = discord ] && ! $discord; then
    echo "  $name: delivered to Discord as written, left out until Discord is set."
    continue
  fi
  [ "$deliver" = discord ] && ! $discord && deliver=log
  args=(--description "$(header "$file" description)" --prompt "$(body "$file")" --deliver "${deliver:-log}")
  [ "$deliver" = discord ] && args+=(--deliver-chat-id "$DISCORD_HOME_CHANNEL")
  skills=$(header "$file" skills)
  [ -n "$skills" ] && args+=(--skills "$skills")
  [ "$(header "$file" direct)" = yes ] && args+=(--deliver-only --mirror-to-session)
  # Under Docker Compose the desk made the route's secret: the route takes it, created or updated.
  route_secret=$($in_container && secret "route_$name" || true)
  [ -n "$route_secret" ] && args+=("--secret=$route_secret")
  # A route on its own profile is registered twice, with one secret: in the main profile's table, which serves the HTTP
  # route under /p/<profile>/, and in the profile's own subscriptions (hermes -p <profile> webhook …), whose store the
  # gateway admits the call from. Found in neither: created in both; found in the main table: updated in both, the secret
  # kept (the profile's copy is made only when the main one is created, the secret being printed once). A route moved
  # onto a profile after its creation (the trader's, 2 Dec. 2026) is registered in the profile by hand with the secret
  # the desk keeps (hermes -p <profile> webhook add <name> … --route-profile <profile> --secret …), then the desk's URL
  # set to /p/<profile>/… with npm run set-hermes.
  profile=$(header "$file" profile)
  if [ -n "$profile" ]; then
    ensure_profile "$profile" "$(header "$file" model)" "$(header "$file" reasoning)" "$(header "$file" api_key_env)" "$(header "$file" homeassistant)"
    args+=(--route-profile "$profile")
  fi
  if grep -q "◆ $name\$" <<<"$routes"; then
    hermes webhook add "$name" "${args[@]}" >/dev/null
    [ -n "$profile" ] && hermes -p "$profile" webhook list 2>/dev/null | grep -q "◆ $name\$" && hermes -p "$profile" webhook add "$name" "${args[@]}" >/dev/null
    echo "  $name: updated from $file (its secret unchanged)."
  else
    echo "  $name: created from $file. Its URL and secret, for Settings › Hermes:"
    created=$(hermes webhook add "$name" "${args[@]}")
    grep -E "Created|URL:|Secret:" <<<"$created" | sed "s#http://localhost:8644#http://127.0.0.1:${port}#; s/^/    /"
    if [ -n "$profile" ]; then
      secret=$(sed -n 's/^ *Secret: *//p' <<<"$created" | head -1)
      [ -n "$secret" ] && hermes -p "$profile" webhook add "$name" "${args[@]}" "--secret=$secret" >/dev/null && echo "    (registered in profile $profile too)"
      unset secret
    fi
    unset created
  fi
done

echo
echo "Scheduled jobs:"
jobs=$(hermes cron list 2>/dev/null || true)
job_id() { awk -v name="$1" '/^  [0-9a-f]+ \[/ { id = $1 } index($0, "Name:") && substr($0, index($0, "Name:") + 5) ~ "^ *" name "$" { print id; exit }' <<<"$jobs"; }
# A file on stdin into Hermes' scripts folder, written in through the container and owned by Hermes' account.
to_scripts() { in_hermes -c 'd=/opt/data/scripts; mkdir -p "$d" && cat >"$d/$1" && chmod 755 "$d/$1" && chown "$PUID:$PGID" "$d" "$d/$1"' sh "$1"; }
# A job marked `direct: yes` sends its text as it is, no model: the text becomes a script Hermes runs on schedule. A job
# with `monitor: <file>` has Hermes run prompts/scripts/<file> at each tick first, and the model only when its output
# differs from the last run's (Hermes' monitor mode); an empty `monitor` takes it off.
for file in prompts/jobs/*.md; do
  name=$(header "$file" name)
  # A job turned off, by its file (`off: yes`: a feature the desk does not offer now) or in .env (HERMES_JOBS_OFF: its
  # file's name without .md, the jobs separated by spaces; the job names have spaces of their own): paused if Hermes has
  # it, never created.
  if [[ " ${HERMES_JOBS_OFF:-} " == *" $(basename "$file" .md | sed 's/\.local$//') "* || "$(header "$file" off)" = yes ]]; then
    id=$(job_id "$name")
    [ -n "$id" ] && hermes cron pause "$id" >/dev/null 2>&1
    echo "  $name: off."
    continue
  fi
  schedule=$(header "$file" schedule)
  skill=$(header "$file" skill)
  deliver=$(target "$(header "$file" deliver)")
  prompt=$(body "$file")
  monitor=$(header "$file" monitor)
  [ -n "$monitor" ] && to_scripts "$monitor" <"prompts/scripts/$monitor"
  id=$(job_id "$name")
  if [ "$(header "$file" direct)" = yes ]; then
    script="$(basename "$file" .md | sed 's/\.local$//').sh"
    printf '#!/bin/bash\n# Written by setup.sh from %s: the text delivered as it is.\ncat <<'"'"'TEXT'"'"'\n%s\nTEXT\n' "$file" "$prompt" | to_scripts "$script"
    if [ -n "$id" ]; then
      hermes cron edit "$id" --schedule "$schedule" --deliver "$deliver" --no-agent --script "$script" >/dev/null
      echo "  $name: updated from $file ($schedule, delivered as written)."
    else
      hermes cron create "$schedule" --name "$name" --deliver "$deliver" --no-agent --script "$script" | grep -E "Next run" | sed "s#^ *#  $name: created from $file, delivered as written, #"
    fi
  elif [ -n "$id" ]; then
    hermes cron edit "$id" --schedule "$schedule" --prompt "$prompt" --deliver "$deliver" ${skill:+--skill "$skill"} --monitor-script "$monitor" >/dev/null
    # Turned on again after HERMES_JOBS_OFF: resumed (a job already running answers an error, ignored).
    hermes cron resume "$id" >/dev/null 2>&1 || true
    echo "  $name: updated from $file ($schedule)."
  else
    hermes cron create "$schedule" --name "$name" --deliver "$deliver" ${skill:+--skill "$skill"} ${monitor:+--monitor-script "$monitor"} "$prompt" | grep -E "Next run" | sed "s#^ *#  $name: created from $file, #"
  fi
done

if [ -z "$key_var" ]; then
  echo
  echo "$provider signs in with your account, once: $($in_container && echo "docker compose exec hermes" || echo "docker exec -it flight-desk-hermes") hermes auth add $provider"
fi

# Under Docker Compose the desk takes its MCP address, token and routes itself.
if ! $in_container; then
  subnet="${HERMES_SUBNET:-172.30.0.0/24}"
  echo
  echo "The desk's Settings › Hermes: MCP host $(sed 's#\(.*\)/.*#\1#;s#\.0$#.1#' <<<"$subnet"), port 8652, the token of .env (FLIGHT_DESK_MCP_TOKEN); the routes above."
fi
# The whole run done: the next start with the same inputs skips it.
if $in_container; then echo "$inputs" >"$applied"; fi
