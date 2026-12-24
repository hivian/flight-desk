#!/usr/bin/env bash
# A desk to try a version on, beside the one you trade with: the README's Docker install in a folder, volumes and a port
# of its own.
#   scripts/preprod.sh new [version]     erase the data of this trial desk and start from its first screen
#   scripts/preprod.sh update [version]  change its version, its data kept
#   scripts/preprod.sh direct [folder]   the code of a working folder as it stands, nothing committed, its data kept
#                                        (default: this one)
#   scripts/preprod.sh stop | start | status
# version: main (default), a branch, a tag (v0.6.2) or a pull request's number (182).
# From another computer: ssh -L 8750:localhost:8750 <you>@<machine>, then http://localhost:8750
#
# PREPROD_DIR and PREPROD_PORT choose the folder and the port. What is yours alone stays out of the repository, in a folder
# you name once with `git config preprod.own <folder>`: preprod.yml, more services for Docker Compose, and preprod.sh,
# which may set EXTRA_SERVICES (their names) and define before_direct <folder> (its failure stops everything) and
# once_up <folder> [HEAD].
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
DIR=${PREPROD_DIR:-$(dirname "$ROOT")/flight-desk-preprod}
PORT=${PREPROD_PORT:-8750}
OWN=$(git -C "$ROOT" config --type=path preprod.own || true)
REPO=https://github.com/hivian/flight-desk.git
export COMPOSE_PROJECT_NAME=flight-desk-preprod

EXTRA_SERVICES=()
before_direct() { :; }
once_up() { :; }
# shellcheck source=/dev/null
if [ -n "$OWN" ] && [ -f "$OWN/preprod.sh" ]; then . "$OWN/preprod.sh"; fi

compose() {
  local files=(-f "$DIR/docker-compose.yml" -f "$DIR/docker-compose.override.yml")
  if [ -n "$OWN" ] && [ -f "$OWN/preprod.yml" ]; then files+=(-f "$OWN/preprod.yml"); fi
  docker compose --project-directory "$DIR" "${files[@]}" "$@"
}

checkout() {
  [ -d "$DIR/.git" ] || git clone -q "$REPO" "$DIR"
  local ref=$1
  [[ $ref =~ ^[0-9]+$ ]] && ref=pull/$ref/head
  git -C "$DIR" fetch -q origin "$ref"
  # Forced: `direct` leaves a working folder's code there.
  git -C "$DIR" checkout -q -f --detach FETCH_HEAD
  git -C "$DIR" clean -fdq
  git -C "$DIR" log -1 --format='%h %s' >"$DIR/.git/preprod"
  settings
}

settings() {
  printf 'DESK_PORT=%s\nCOMPOSE_PROJECT_NAME=%s\n' "$PORT" "$COMPOSE_PROJECT_NAME" >"$DIR/.env"
  # Never a live account here: a second login would cut your desk's. Hermes' scheduled jobs are off: they would spend the
  # Claude key with nobody reading.
  cat >"$DIR/docker-compose.override.yml" <<'YAML'
services:
  ib-gateway-live:
    profiles: [never]
  hermes-setup:
    environment:
      HERMES_JOBS_OFF: daily-signal flight-desk-trader-live flight-desk-weekly weekly-dossier
YAML
}

# The folder's code put in the trial desk, without what git ignores (keys, data, node_modules), and the page built; the
# desk's container reads them in place of its image's.
direct() {
  local src change
  src=$(git -C "$1" rev-parse --show-toplevel)
  [ -d "$DIR/.git" ] || { echo "No trial desk yet: scripts/preprod.sh new first." >&2; exit 1; }
  git -C "$src" fetch -q origin main
  before_direct "$src"
  (cd "$src" && npx vite build --logLevel error)
  change=$(rsync -rlpci --delete --exclude=/.git --exclude=node_modules --exclude=/.env --exclude=/docker-compose.override.yml --filter=':- .gitignore' "$src/" "$DIR/")
  mkdir -p "$DIR/dist/web"
  rsync -a --delete "$src/dist/web/" "$DIR/dist/web/"
  settings
  cat >>"$DIR/docker-compose.override.yml" <<'YAML'
  desk:
    volumes:
      - ./shared:/app/shared:ro
      - ./engine:/app/engine:ro
      - ./dist/web:/app/dist/web:ro
YAML
  echo "direct: $(basename "$src"), $(git -C "$src" log -1 --format='%h %s'), $(git -C "$src" status --short -uno | wc -l) file(s) changed since, $(git -C "$src" rev-list --count HEAD..origin/main) commit(s) behind main" >"$DIR/.git/preprod"
  # What the mounted code cannot change: the image's dependencies, Hermes' prompts.
  if grep -qE ' (package-lock\.json|Dockerfile)$' <<<"$change"; then compose build -q desk; fi
  # The long form: a Mac's bash 3.2 takes an empty array for an unset name.
  compose up -d --no-deps docker-proxy ib-gateway ${EXTRA_SERVICES[@]+"${EXTRA_SERVICES[@]}"}
  compose up -d --no-deps --force-recreate -t 2 desk
  if grep -qE ' hermes/.*[^/]$' <<<"$change"; then compose up -d --force-recreate hermes-setup hermes; fi
  answers
  once_up "$src"
}

launch() {
  compose up -d --build
  answers
  once_up "$DIR" HEAD
}

answers() {
  for _ in $(seq 120); do
    if curl -fsS -o /dev/null "http://localhost:$PORT" 2>/dev/null; then
      echo "Trial desk ready: http://localhost:$PORT ($(cat "$DIR/.git/preprod"))"
      return
    fi
    sleep 1
  done
  echo "The trial desk does not answer: docker logs $COMPOSE_PROJECT_NAME-desk-1" >&2
  exit 1
}

case "${1:-}" in
  new) checkout "${2:-main}"; compose down -v --remove-orphans; launch ;;
  update) checkout "${2:-main}"; launch ;;
  direct) direct "${2:-$ROOT}" ;;
  stop) compose stop ;;
  start) compose start ;;
  status) cat "$DIR/.git/preprod"; compose ps -a --format '{{.Service}}: {{.Status}}' ;;
  *) sed -n '2,15s/^# \{0,1\}//p' "$0"; exit 1 ;;
esac
