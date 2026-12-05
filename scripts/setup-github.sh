#!/usr/bin/env bash
#
# Applies this repository's GitHub settings: description and topics, merge options,
# security features, Actions permissions, branch and tag protection, labels.
#
# Safe to run again; it sets every value explicitly. Needs the GitHub CLI (gh), logged in
# as a user with admin rights on the repository, and Node.js. Files such as the issue
# templates and dependabot.yml live in .github/ and are not touched here.
#
# Usage: scripts/setup-github.sh [-n|--dry-run] [-y|--yes] [--repo OWNER/NAME]
#
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: scripts/setup-github.sh [options]

Applies the repository settings described in CONTRIBUTING.md and SECURITY.md to GitHub.

Options:
  -n, --dry-run        Show every change without making it
  -y, --yes            Do not ask for confirmation
      --repo OWNER/NAME  Repository to configure (default: the one in package.json)
  -h, --help           Show this help

Requires: gh (logged in with admin rights on the repository) and node.
EOF
}

die() { printf 'error: %s\n' "$*" >&2; exit 1; }
heading() { printf '\n==> %s\n' "$*"; }

DRY_RUN=0
ASSUME_YES=0
SLUG=""
while [ $# -gt 0 ]; do
  case "$1" in
    -n|--dry-run) DRY_RUN=1 ;;
    -y|--yes) ASSUME_YES=1 ;;
    --repo)
      [ $# -ge 2 ] || die "--repo needs a value such as OWNER/NAME"
      SLUG="$2"
      shift
      ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; die "unknown option: $1" ;;
  esac
  shift
done

cd "$(dirname "$0")/.."

command -v gh >/dev/null 2>&1 || die "the GitHub CLI (gh) is not installed: https://cli.github.com"
command -v node >/dev/null 2>&1 || die "node is not installed"
gh auth status >/dev/null 2>&1 || die "gh is not logged in; run: gh auth login"

# --- What to configure ---------------------------------------------------------------------

pkg() { node -p "$1" 2>/dev/null; }

NAME="$(pkg 'require("./package.json").name')"
DESCRIPTION="$(pkg 'require("./package.json").description')"
if [ -z "$SLUG" ]; then
  SLUG="$(pkg '(/github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(require("./package.json").repository.url) || []).slice(1, 3).join("/")')"
fi
[ -n "$NAME" ] && [ -n "$DESCRIPTION" ] || die "could not read name and description from package.json"
case "$SLUG" in
  */*) ;;
  *) die "could not work out the repository; pass --repo OWNER/NAME" ;;
esac

json_str() { node -p 'JSON.stringify(process.argv[1])' -- "$1"; }

DESCRIPTION_JSON="$(json_str "$DESCRIPTION")"
HOMEPAGE_JSON="$(json_str "https://www.npmjs.com/package/$NAME")"

TOPICS='["mcp","mcp-server","model-context-protocol","obsidian","obsidian-md","obsidian-vault","knowledge-graph","dataview","pkm","second-brain","markdown","claude","claude-desktop","llm","ai","typescript","nodejs"]'

# The name of the job in .github/workflows/test.yml that waits for the whole test matrix.
REQUIRED_CHECK="CI result"

# --- Who is running this, and may they ------------------------------------------------------

REPO_INFO="$(gh api "repos/$SLUG" --jq '[.full_name, .default_branch, (.permissions.admin | tostring)] | join(" ")')" ||
  die "cannot read $SLUG; is the name right and is gh logged in to the account that owns it?"
[ -n "$REPO_INFO" ] || die "cannot read $SLUG; is the name right and is gh logged in to the account that owns it?"
FULL_NAME="${REPO_INFO%% *}"
REST="${REPO_INFO#* }"
DEFAULT_BRANCH="${REST%% *}"
IS_ADMIN="${REST#* }"
[ "$IS_ADMIN" = "true" ] || die "the logged-in gh user has no admin rights on $FULL_NAME"
SLUG="$FULL_NAME"

ME_ID="$(gh api user --jq .id)"
ME_LOGIN="$(gh api user --jq .login)"

# The maintainer may push to the protected branch and to release tags directly, which is what
# scripts/release.sh does. Everyone else goes through pull requests.
BYPASS_USER="{\"actor_id\": $ME_ID, \"actor_type\": \"User\", \"bypass_mode\": \"always\"}"
BYPASS_ADMIN_ROLE='{"actor_id": 5, "actor_type": "RepositoryRole", "bypass_mode": "always"}'

printf 'Repository: %s (default branch: %s), acting as %s\n' "$SLUG" "$DEFAULT_BRANCH" "$ME_LOGIN"

if [ "$DRY_RUN" -eq 0 ] && [ "$ASSUME_YES" -eq 0 ]; then
  cat <<EOF

This will change the following on GitHub:
  - description, website, topics; issues and discussions on, wiki and projects off
  - pull requests: squash merge only, branches deleted after merge, auto-merge allowed
  - security: Dependabot alerts and security updates, private vulnerability reporting,
    secret scanning with push protection, CodeQL code scanning
  - Actions: read-only token by default, GitHub-owned actions plus codecov, approval for every
    first-time outside contributor
  - rules for $DEFAULT_BRANCH: no deletion or force push, pull requests must pass "$REQUIRED_CHECK"
    (you can still push to it yourself)
  - rules for v* tags: no deletion or moving
  - labels used by Dependabot and the issue forms
EOF
  [ -t 0 ] || die "not a terminal; use --yes to skip the question"
  printf '\nApply to %s? [y/N] ' "$SLUG"
  read -r answer
  case "$answer" in y|Y|yes|YES) ;; *) die "cancelled" ;; esac
fi

# --- Helpers --------------------------------------------------------------------------------

FAILED=0
FAILURES=""

# api METHOD PATH [JSON]: one call to the GitHub REST API (printed instead, in a dry run).
api() {
  local method=$1 path=$2 body=${3-}
  if [ "$DRY_RUN" -eq 1 ]; then
    printf '      %s /%s\n' "$method" "$path"
    [ -z "$body" ] || printf '%s\n' "$body" | sed 's/^/        /'
    return 0
  fi
  if [ -n "$body" ]; then
    printf '%s' "$body" | gh api -X "$method" "$path" --input - >/dev/null
  else
    gh api -X "$method" "$path" >/dev/null
  fi
}

# gh_write ARGS...: any other gh command that changes something.
gh_write() {
  if [ "$DRY_RUN" -eq 1 ]; then
    printf '      $ gh %s\n' "$*"
  else
    gh "$@" >/dev/null
  fi
}

# step "what it does" COMMAND...: runs the command and reports, without stopping at a failure.
step() {
  local label=$1 output status
  shift
  if [ "$DRY_RUN" -eq 1 ]; then
    printf '  - %s\n' "$label"
    "$@"
    return 0
  fi
  if output="$("$@" 2>&1)"; then
    printf '  ok      %s\n' "$label"
  else
    status=$?
    printf '  FAILED  %s\n' "$label"
    printf '%s\n' "$output" | sed 's/^/          /'
    FAILED=$((FAILED + 1))
    FAILURES="$FAILURES
  - $label (exit $status)"
  fi
}

ruleset_body() { # NAME TARGET REF_PATTERNS RULES BYPASS_ACTOR
  cat <<EOF
{
  "name": "$1",
  "target": "$2",
  "enforcement": "active",
  "bypass_actors": [$5],
  "conditions": {"ref_name": {"include": $3, "exclude": []}},
  "rules": $4
}
EOF
}

# ruleset_apply NAME TARGET REF_PATTERNS RULES: creates the ruleset, or updates the one with that name.
ruleset_apply() {
  local name=$1 target=$2 refs=$3 rules=$4 id method path body
  id="$(gh api "repos/$SLUG/rulesets" --jq ".[] | select(.name == \"$name\") | .id" 2>/dev/null || true)"
  if [ -n "$id" ]; then
    method=PUT
    path="repos/$SLUG/rulesets/$id"
  else
    method=POST
    path="repos/$SLUG/rulesets"
  fi
  body="$(ruleset_body "$name" "$target" "$refs" "$rules" "$BYPASS_USER")"
  if api "$method" "$path" "$body"; then
    return 0
  fi
  [ "$DRY_RUN" -eq 0 ] || return 1
  # GitHub did not accept the owner as a bypass actor; use the repository admin role instead.
  body="$(ruleset_body "$name" "$target" "$refs" "$rules" "$BYPASS_ADMIN_ROLE")"
  api "$method" "$path" "$body"
}

label() { # NAME COLOR DESCRIPTION
  gh_write label create "$1" --color "$2" --description "$3" --force --repo "$SLUG"
}

# --- Settings -------------------------------------------------------------------------------

heading "Repository"
step "description, website, features, merge options" api PATCH "repos/$SLUG" "$(cat <<EOF
{
  "description": $DESCRIPTION_JSON,
  "homepage": $HOMEPAGE_JSON,
  "has_issues": true,
  "has_projects": false,
  "has_wiki": false,
  "allow_squash_merge": true,
  "allow_merge_commit": false,
  "allow_rebase_merge": false,
  "allow_auto_merge": true,
  "allow_update_branch": true,
  "delete_branch_on_merge": true,
  "squash_merge_commit_title": "PR_TITLE",
  "squash_merge_commit_message": "PR_BODY"
}
EOF
)"
step "topics" api PUT "repos/$SLUG/topics" "{\"names\": $TOPICS}"
step "discussions on" gh_write repo edit "$SLUG" --enable-discussions

heading "Security"
step "Dependabot alerts" api PUT "repos/$SLUG/vulnerability-alerts"
step "Dependabot security updates" api PUT "repos/$SLUG/automated-security-fixes"
step "private vulnerability reporting" api PUT "repos/$SLUG/private-vulnerability-reporting"
step "secret scanning and push protection" api PATCH "repos/$SLUG" \
  '{"security_and_analysis": {"secret_scanning": {"status": "enabled"}, "secret_scanning_push_protection": {"status": "enabled"}}}'
step "CodeQL code scanning (JavaScript/TypeScript and workflows)" api PATCH "repos/$SLUG/code-scanning/default-setup" \
  '{"state": "configured", "query_suite": "default", "languages": ["javascript-typescript", "actions"]}'

heading "GitHub Actions"
step "actions enabled, only selected ones allowed" api PUT "repos/$SLUG/actions/permissions" \
  '{"enabled": true, "allowed_actions": "selected"}'
step "allowed actions: GitHub-owned and codecov" api PUT "repos/$SLUG/actions/permissions/selected-actions" \
  '{"github_owned_allowed": true, "verified_allowed": false, "patterns_allowed": ["codecov/codecov-action@*"]}'
step "workflow token is read-only and cannot approve pull requests" api PUT "repos/$SLUG/actions/permissions/workflow" \
  '{"default_workflow_permissions": "read", "can_approve_pull_request_reviews": false}'
step "approval needed to run workflows for outside contributors" api PUT "repos/$SLUG/actions/permissions/fork-pr-contributor-approval" \
  '{"approval_policy": "all_external_contributors"}'

heading "Branch and tag rules"
BRANCH_RULES="$(cat <<EOF
[
  {"type": "deletion"},
  {"type": "non_fast_forward"},
  {
    "type": "pull_request",
    "parameters": {
      "required_approving_review_count": 0,
      "dismiss_stale_reviews_on_push": true,
      "require_code_owner_review": false,
      "require_last_push_approval": false,
      "required_review_thread_resolution": true,
      "allowed_merge_methods": ["squash"]
    }
  },
  {
    "type": "required_status_checks",
    "parameters": {
      "strict_required_status_checks_policy": false,
      "do_not_enforce_on_create": false,
      "required_status_checks": [{"context": "$REQUIRED_CHECK"}]
    }
  }
]
EOF
)"
TAG_RULES='[{"type": "deletion"}, {"type": "update", "parameters": {"update_allows_fetch_and_merge": false}}]'
step "$DEFAULT_BRANCH: no deletion or force push, pull requests need passing checks" \
  ruleset_apply "Protect default branch" branch '["~DEFAULT_BRANCH"]' "$BRANCH_RULES"
step "v* tags cannot be deleted or moved" \
  ruleset_apply "Protect release tags" tag '["refs/tags/v*"]' "$TAG_RULES"

heading "Labels"
step "dependencies" label dependencies 0366d6 "Pull requests that update a dependency"
step "ci" label ci ededed "Changes to the CI workflows"
step "breaking-change" label breaking-change b60205 "Changes behaviour that users rely on"
step "needs-info" label needs-info fbca04 "Waiting for more details from the reporter"
step "security" label security d93f0b "Related to the security of the server"

# --- Result ---------------------------------------------------------------------------------

if [ "$DRY_RUN" -eq 1 ]; then
  printf '\nDry run: nothing was changed.\n'
  exit 0
fi

if [ "$FAILED" -gt 0 ]; then
  printf '\n%s step(s) failed:%s\n' "$FAILED" "$FAILURES"
  printf 'Fix the cause and run this script again; the steps that worked are repeated harmlessly.\n'
  exit 1
fi

cat <<EOF

Done. Worth a look:
  Rules       https://github.com/$SLUG/rules
  Security    https://github.com/$SLUG/security
  Settings    https://github.com/$SLUG/settings

Not possible through the API: upload a social preview image (1280x640) under
Settings > General > Social preview.
EOF
