#!/usr/bin/env bash
# The repository's settings on GitHub, applied through the gh CLI (gh auth login first): description, topics, merge
# rules, security features, Pages, and the ruleset that guards main. Run it again after a change: each step overwrites.
# It never changes the repository's visibility.
#   scripts/github-settings.sh [owner/repo]
set -euo pipefail

repo=${1:-hivian/flight-desk}
command -v gh >/dev/null || { echo "gh is needed: https://cli.github.com, then gh auth login" >&2; exit 1; }
api() { gh api -H "Accept: application/vnd.github+json" "$@" >/dev/null; }

echo "Description, site, features and merge options…"
api -X PATCH "repos/$repo" --input - <<'JSON'
{
  "description": "Open-source trading desk for Interactive Brokers: chart, plan, order and journal on one screen, with risk checks before every order and an AI assistant that reads the desk.",
  "homepage": "https://hivian.github.io/flight-desk/",
  "has_wiki": false,
  "has_projects": false,
  "has_discussions": true,
  "allow_squash_merge": true,
  "allow_merge_commit": false,
  "allow_rebase_merge": false,
  "allow_auto_merge": true,
  "delete_branch_on_merge": true,
  "squash_merge_commit_title": "PR_TITLE",
  "squash_merge_commit_message": "PR_BODY"
}
JSON

echo "Topics…"
api -X PUT "repos/$repo/topics" --input - <<'JSON'
{ "names": ["trading", "interactive-brokers", "ibkr", "trading-journal", "trading-platform", "risk-management", "position-sizing",
  "self-hosted", "charting", "technical-analysis", "ai-assistant", "mcp", "typescript", "react"] }
JSON

echo "Security: private vulnerability reports, Dependabot alerts and fixes, secret scanning with push protection…"
api -X PUT "repos/$repo/private-vulnerability-reporting"
api -X PUT "repos/$repo/vulnerability-alerts"
api -X PUT "repos/$repo/automated-security-fixes"
api -X PATCH "repos/$repo" --input - <<'JSON' || echo "  secret scanning: available once the repository is public."
{ "security_and_analysis": { "secret_scanning": { "status": "enabled" }, "secret_scanning_push_protection": { "status": "enabled" } } }
JSON

echo "Actions: read-only token by default, allowed to open release-please's pull request…"
api -X PUT "repos/$repo/actions/permissions/workflow" -f default_workflow_permissions=read -F can_approve_pull_request_reviews=true

echo "Pages, published by the Site workflow…"
api -X POST "repos/$repo/pages" -f build_type=workflow 2>/dev/null || api -X PUT "repos/$repo/pages" -f build_type=workflow

echo "Ruleset of main: pull requests only, squashed, checks green and up to date, linear history, no force push nor deletion…"
ruleset=$(cat <<'JSON'
{
  "name": "main",
  "target": "branch",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] } },
  "bypass_actors": [],
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    { "type": "required_linear_history" },
    { "type": "pull_request", "parameters": {
        "required_approving_review_count": 0,
        "dismiss_stale_reviews_on_push": true,
        "require_code_owner_review": false,
        "require_last_push_approval": false,
        "required_review_thread_resolution": true,
        "allowed_merge_methods": ["squash"] } },
    { "type": "required_status_checks", "parameters": {
        "strict_required_status_checks_policy": true,
        "required_status_checks": [ { "context": "Checks" }, { "context": "Docker image" }, { "context": "Conventional title" } ] } }
  ]
}
JSON
)
id=$(gh api "repos/$repo/rulesets" --jq '.[] | select(.name == "main") | .id' 2>/dev/null || true)
if [ -n "$id" ]; then
  printf '%s' "$ruleset" | api -X PUT "repos/$repo/rulesets/$id" --input -
else
  printf '%s' "$ruleset" | api -X POST "repos/$repo/rulesets" --input - || echo "  rulesets on a private repository need GitHub Pro: run this again once it is public."
fi

echo "Done. Still by hand: the social preview image (Settings › General › Social preview, site/media/social-preview.png)."
