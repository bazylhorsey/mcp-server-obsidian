#!/usr/bin/env bash
#
# Push the current branch, publish the package to npm and create a GitHub
# release for the version in package.json.
#
# The script never commits: commit your changes first, then run it. It is safe
# to run again after a failure; steps that already happened are skipped.
#
#   scripts/release.sh            # check, push, publish, tag, release
#   scripts/release.sh --dry-run  # show what would happen, change nothing
#   scripts/release.sh --help
#
# Works with the bash 3.2 that ships with macOS.

set -euo pipefail

REMOTE="origin"
DRY_RUN=0
SKIP_CHECKS=0
DRAFT=0
ASSUME_YES=0
ANY_BRANCH=0
ATTACH_TARBALL=1
PUBLISH_NPM=1
OTP=""
NPM_REGISTRY=""
MIN_NODE="22.13.0"

usage() {
  cat <<'EOF'
Usage: scripts/release.sh [options]

Pushes the current branch, publishes the package to npm, tags the version from
package.json as vX.Y.Z and creates the GitHub release, with the matching
CHANGELOG.md section as notes and the published tarball attached.

Commit your changes before running it; the script makes no commits. It needs
gh and npm to be logged in (gh auth login, npm login).

Options:
  -n, --dry-run       Show what would be done without pushing, publishing, tagging or releasing
  -y, --yes           Do not ask for confirmation
      --draft         Create the GitHub release as a draft
      --skip-checks   Do not run "npm ci" and "npm run check" first
      --any-branch    Allow releasing from a branch other than the default branch
      --no-npm        Do not publish to npm
      --otp CODE      One-time password for npm, if your account asks for one
      --no-tarball    Do not attach the package tarball to the GitHub release
      --remote NAME   Git remote to push to (default: origin)
  -h, --help          Show this help

Before releasing a new version:
  1. set "version" in package.json (npm version X.Y.Z --no-git-tag-version)
     and in server.json
  2. add a "## [X.Y.Z] - YYYY-MM-DD" section to CHANGELOG.md
  3. commit
EOF
}

info() { printf '\033[1m==>\033[0m %s\n' "$*"; }
note() { printf '    %s\n' "$*"; }
die() { printf '\033[31merror:\033[0m %s\n' "$*" >&2; exit 1; }
lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }

# Run a command that changes something outside this checkout, or just print
# it in a dry run.
run() {
  if [ "$DRY_RUN" -eq 1 ]; then
    printf '    would run:'
    printf ' %q' "$@"
    printf '\n'
  else
    "$@"
  fi
}

while [ $# -gt 0 ]; do
  case "$1" in
    -n|--dry-run) DRY_RUN=1 ;;
    -y|--yes) ASSUME_YES=1 ;;
    --draft) DRAFT=1 ;;
    --skip-checks) SKIP_CHECKS=1 ;;
    --any-branch) ANY_BRANCH=1 ;;
    --no-npm) PUBLISH_NPM=0 ;;
    --no-tarball) ATTACH_TARBALL=0 ;;
    --otp)
      [ $# -ge 2 ] || die "--otp needs a code"
      OTP="$2"
      shift
      ;;
    --otp=*) OTP="${1#--otp=}" ;;
    --remote)
      [ $# -ge 2 ] || die "--remote needs a name"
      REMOTE="$2"
      shift
      ;;
    --remote=*) REMOTE="${1#--remote=}" ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; die "unknown option: $1" ;;
  esac
  shift
done

# ---------------------------------------------------------------------------
# Where we are and what we have
# ---------------------------------------------------------------------------

cd "$(dirname "$0")/.."
ROOT="$(pwd)"

for tool in git node npm gh; do
  command -v "$tool" >/dev/null 2>&1 || die "$tool is not installed (https://cli.github.com for gh)"
done

git rev-parse --is-inside-work-tree >/dev/null 2>&1 || die "$ROOT is not a git repository"
[ -f package.json ] || die "package.json not found in $ROOT"
[ -f CHANGELOG.md ] || die "CHANGELOG.md not found in $ROOT"

node --input-type=commonjs -e '
  const need = process.argv[1].split(".").map(Number);
  const have = process.versions.node.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (have[i] > need[i]) process.exit(0);
    if (have[i] < need[i]) process.exit(1);
  }
' "$MIN_NODE" || die "Node.js $MIN_NODE or newer is required (found $(node --version))"

REMOTE_URL="$(git remote get-url "$REMOTE" 2>/dev/null)" || die "no git remote named \"$REMOTE\""

# The GitHub repository behind $REMOTE, as OWNER/REPO. gh is pointed at it, so
# that the release is created where the tag is pushed: left to itself gh picks
# a remote by its own rules, which prefer one called "upstream". Empty for a
# remote that is not a plain github.com URL; gh then works it out.
SLUG=""
HOST_PATH="${REMOTE_URL#*://}" # without "https://" or "ssh://"
HOST_PATH="${HOST_PATH#*@}"    # without "git@" or other credentials
case "$HOST_PATH" in
  github.com[:/]*)
    SLUG="${HOST_PATH#github.com[:/]}"
    SLUG="${SLUG%/}"
    SLUG="${SLUG%.git}"
    ;;
esac
case "$SLUG" in
  */*/* | /* | */ | *[!A-Za-z0-9._/-]*) SLUG="" ;;
  */*) ;;
  *) SLUG="" ;;
esac

gh auth status ${SLUG:+--hostname github.com} >/dev/null 2>&1 || die "gh is not logged in; run: gh auth login"

# One call for everything the script needs from package.json. The command is
# the name that "npm install -g" puts on the PATH; the repository is OWNER/REPO
# when package.json points at github.com.
# shellcheck disable=SC2016  # the JavaScript below is meant literally
PACKAGE_INFO="$(node --input-type=commonjs -e '
  const pkg = require("./package.json");
  const bin = typeof pkg.bin === "string" ? [pkg.name] : Object.keys(pkg.bin || {});
  const repository = typeof pkg.repository === "string" ? pkg.repository : (pkg.repository || {}).url || "";
  const match = /github\.com[:\/]([^\/]+\/[^\/#?]+?)(?:\.git)?(?:[#?].*)?$/.exec(repository);
  console.log([pkg.name, pkg.version, bin[0] || "", match ? match[1] : "", pkg.private === true ? "private" : "public"].join("\n"));
')" || die "package.json could not be read"
NAME="$(printf '%s\n' "$PACKAGE_INFO" | sed -n 1p)"
VERSION="$(printf '%s\n' "$PACKAGE_INFO" | sed -n 2p)"
COMMAND="$(printf '%s\n' "$PACKAGE_INFO" | sed -n 3p)"
PACKAGE_SLUG="$(printf '%s\n' "$PACKAGE_INFO" | sed -n 4p)"
VISIBILITY="$(printf '%s\n' "$PACKAGE_INFO" | sed -n 5p)"
TAG="v$VERSION"

case "$VERSION" in
  [0-9]*.[0-9]*.[0-9]*) ;;
  *) die "package.json version \"$VERSION\" does not look like X.Y.Z" ;;
esac

if [ -f package-lock.json ]; then
  LOCK_VERSION="$(node --input-type=commonjs -p 'require("./package-lock.json").version')"
  [ "$LOCK_VERSION" = "$VERSION" ] ||
    die "package-lock.json says $LOCK_VERSION but package.json says $VERSION; run \"npm install\" and commit"
fi

# server.json describes the same release to the MCP Registry.
if [ -f server.json ]; then
  node --input-type=commonjs -e '
    const pkg = require("./package.json");
    const server = require("./server.json");
    const problems = [];
    if (server.version !== pkg.version) problems.push("its version is " + server.version);
    if (pkg.mcpName && server.name !== pkg.mcpName) problems.push("its name is not the mcpName of package.json");
    for (const entry of server.packages || []) {
      if (entry.registryType !== "npm") continue;
      if (entry.identifier !== pkg.name) problems.push("its npm package is " + entry.identifier);
      if (entry.version !== pkg.version) problems.push("its npm package version is " + entry.version);
    }
    if (problems.length) {
      console.error("server.json: " + problems.join("; "));
      process.exit(1);
    }
  ' || die "server.json does not match package.json ($NAME $VERSION); update it and commit"
fi

BRANCH="$(git symbolic-ref --quiet --short HEAD)" || die "not on a branch (detached HEAD)"
HEAD_SHA="$(git rev-parse HEAD)"

info "Releasing $NAME $TAG from $BRANCH ($(git rev-parse --short HEAD)) to $REMOTE"
[ "$DRY_RUN" -eq 1 ] && note "dry run: nothing will be pushed, published, tagged or released"

# ---------------------------------------------------------------------------
# Preconditions
# ---------------------------------------------------------------------------

if [ -n "$(git status --porcelain)" ]; then
  git status --short >&2
  die "the working tree has uncommitted changes; commit them first (this script does not commit)"
fi

if [ -n "$SLUG" ]; then
  # A renamed repository still answers to its old name; ask for the current one.
  CURRENT_SLUG="$(gh api "repos/$SLUG" --jq .full_name 2>/dev/null || true)"
  if [ -n "$CURRENT_SLUG" ] && [ "$(lower "$CURRENT_SLUG")" != "$(lower "$SLUG")" ]; then
    note "github.com/$SLUG is now github.com/$CURRENT_SLUG; pushing to the old address still works"
    note "to update the remote: git remote set-url $REMOTE ${REMOTE_URL%"$SLUG"*}$CURRENT_SLUG${REMOTE_URL##*"$SLUG"}"
    SLUG="$CURRENT_SLUG"
  fi

  # package.json is what npm shows; it must not send people to another repository.
  if [ -n "$PACKAGE_SLUG" ] && [ "$(lower "$PACKAGE_SLUG")" != "$(lower "$SLUG")" ]; then
    die "package.json points at github.com/$PACKAGE_SLUG, but \"$REMOTE\" is github.com/$SLUG.
       If the repository is to be renamed, do that first:
           gh repo rename ${PACKAGE_SLUG#*/} --repo $SLUG
       Otherwise correct \"repository\", \"bugs\" and \"homepage\" in package.json."
  fi
fi

DEFAULT_BRANCH="$(gh repo view ${SLUG:+"$SLUG"} --json defaultBranchRef --jq .defaultBranchRef.name 2>/dev/null || true)"
if [ -n "$DEFAULT_BRANCH" ] && [ "$BRANCH" != "$DEFAULT_BRANCH" ] && [ "$ANY_BRANCH" -eq 0 ]; then
  die "on \"$BRANCH\", but releases are cut from \"$DEFAULT_BRANCH\" (use --any-branch to override)"
fi

info "Fetching $REMOTE"
git fetch --quiet --tags "$REMOTE"

if git rev-parse --verify --quiet "refs/remotes/$REMOTE/$BRANCH" >/dev/null; then
  if ! git merge-base --is-ancestor "refs/remotes/$REMOTE/$BRANCH" HEAD; then
    die "$REMOTE/$BRANCH has commits you do not have; pull or rebase first"
  fi
fi

# A tag that already exists is fine if it is this commit (a re-run), and a
# mistake otherwise.
TAG_EXISTS=0
if git rev-parse --verify --quiet "refs/tags/$TAG" >/dev/null; then
  TAG_SHA="$(git rev-parse "refs/tags/$TAG^{commit}")"
  [ "$TAG_SHA" = "$HEAD_SHA" ] ||
    die "tag $TAG already exists on $(git rev-parse --short "$TAG_SHA"); set a new version in package.json and CHANGELOG.md"
  TAG_EXISTS=1
fi

# npm: logged in, and the name is free or ours. A version that is already
# published is not published again (it is compared with this build below).
ON_NPM=0
NPM_USER=""
if [ "$PUBLISH_NPM" -eq 1 ]; then
  [ "$VISIBILITY" = "public" ] || die "package.json has \"private\": true, so npm will not publish it (use --no-npm to skip npm)"
  NPM_REGISTRY="$(npm config get registry)"
  NPM_USER="$(npm whoami 2>/dev/null)" || die "npm is not logged in to $NPM_REGISTRY; run: npm login (or use --no-npm to skip npm)"

  if [ "$(npm view "$NAME@$VERSION" version 2>/dev/null || true)" = "$VERSION" ]; then
    ON_NPM=1
    note "$NAME@$VERSION is already on npm"
  elif [ "$(npm view "$NAME" name 2>/dev/null || true)" != "$NAME" ]; then
    note "$NAME is not on npm yet; this will be its first version (published as $NPM_USER)"
  else
    # The package exists: it has to be ours. Maintainers are listed as
    # "name <email>" or as { name, email }, depending on the npm version; if
    # the list cannot be read, npm itself decides when publishing.
    NPM_OWNERS="$(npm view "$NAME" maintainers --json 2>/dev/null || true)"
    printf '%s' "$NPM_OWNERS" | node --input-type=commonjs -e '
      let text = "";
      process.stdin.on("data", chunk => (text += chunk)).on("end", () => {
        let owners;
        try { owners = [].concat(JSON.parse(text)); } catch { process.exit(0); }
        const names = owners
          .map(owner => (typeof owner === "string" ? owner.split(" <")[0] : (owner && owner.name) || ""))
          .filter(Boolean);
        process.exit(names.length === 0 || names.includes(process.argv[1]) ? 0 : 1);
      });
    ' "$NPM_USER" || die "$NAME on npm belongs to someone else (you are logged in as $NPM_USER); choose another \"name\" in package.json"
    note "npm: publishing as $NPM_USER"
  fi
fi

NOTES="$(mktemp -t release-notes.XXXXXX)"
WORK="$(mktemp -d -t release-pack.XXXXXX)"
trap 'rm -rf "$NOTES" "$WORK"' EXIT

# The release notes are this version's section of CHANGELOG.md, plus the
# link definitions it uses.
# shellcheck disable=SC2016  # the JavaScript below is meant literally
node --input-type=commonjs -e '
  const fs = require("fs");
  const [version, out] = process.argv.slice(1);
  const lines = fs.readFileSync("CHANGELOG.md", "utf8").split(/\r?\n/);
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const start = lines.findIndex(line => new RegExp("^## \\[?v?" + escaped + "\\]?(\\s|$)").test(line));
  if (start === -1) process.exit(3);
  let end = lines.findIndex((line, index) => index > start && /^## /.test(line));
  if (end === -1) end = lines.length;
  const isDefinition = line => /^\[[^\]]+\]:\s/.test(line);
  const body = lines.slice(start + 1, end).filter(line => !isDefinition(line)).join("\n").trim();
  if (!body) process.exit(4);
  const definitions = lines.filter(line => isDefinition(line) && body.includes(line.slice(0, line.indexOf("]") + 1)));
  fs.writeFileSync(out, body + (definitions.length ? "\n\n" + definitions.join("\n") : "") + "\n");
' "$VERSION" "$NOTES" || die "CHANGELOG.md has no (non-empty) section for $VERSION; add \"## [$VERSION] - $(date +%Y-%m-%d)\""

note "release notes: $(wc -l < "$NOTES" | tr -d ' ') lines from CHANGELOG.md"

# ---------------------------------------------------------------------------
# Checks
# ---------------------------------------------------------------------------

if [ "$SKIP_CHECKS" -eq 1 ]; then
  info "Skipping checks (--skip-checks)"
else
  info "Installing dependencies (npm ci)"
  npm ci --no-audit --no-fund
  info "Running checks (lint, types, tests, build)"
  npm run check
  info "Checking production dependencies for known vulnerabilities"
  npm audit --omit=dev --audit-level=high

  # The checks must not have changed anything that is tracked.
  [ -z "$(git status --porcelain)" ] || { git status --short >&2; die "the checks changed tracked files; commit or discard them"; }
fi

# The tarball is what goes to npm and what is attached to the GitHub release.
TARBALL=""
TARBALL_NAME=""
if [ "$PUBLISH_NPM" -eq 1 ] || [ "$ATTACH_TARBALL" -eq 1 ]; then
  info "Building the package tarball"
  if [ "$SKIP_CHECKS" -eq 1 ]; then
    # Nothing was installed or built above.
    [ -d node_modules ] || npm ci --no-audit --no-fund
    npm run build
  fi
  # The build above is the one that gets packed; --ignore-scripts keeps
  # script output out of the JSON.
  PACKED="$(npm pack --ignore-scripts --json --pack-destination "$WORK" |
    node --input-type=commonjs -e '
      let text = "";
      process.stdin.on("data", chunk => (text += chunk)).on("end", () => {
        // An array with one entry; tolerate a bare object or one keyed by package name.
        const parsed = JSON.parse(text);
        const packed = Array.isArray(parsed) ? parsed[0] : parsed.filename ? parsed : Object.values(parsed)[0];
        console.log(packed.filename + "\n" + packed.integrity);
      });
    ')"
  TARBALL_NAME="$(printf '%s\n' "$PACKED" | sed -n 1p)"
  TARBALL_INTEGRITY="$(printf '%s\n' "$PACKED" | sed -n 2p)"
  TARBALL="$WORK/$TARBALL_NAME"
  [ -f "$TARBALL" ] || die "npm pack did not produce $TARBALL_NAME"
  note "$TARBALL_NAME ($(du -h "$TARBALL" | cut -f1 | tr -d ' '))"

  if [ "$ON_NPM" -eq 1 ]; then
    # Packing the same files gives the same tarball, so a difference means
    # that the version on npm was built from something else.
    PUBLISHED_INTEGRITY="$(npm view "$NAME@$VERSION" dist.integrity 2>/dev/null || true)"
    if [ -n "$PUBLISHED_INTEGRITY" ] && [ "$PUBLISHED_INTEGRITY" != "$TARBALL_INTEGRITY" ]; then
      die "$NAME@$VERSION on npm is not this build, and a published version cannot be replaced; set a new version in package.json, server.json and CHANGELOG.md"
    fi
  fi
fi

if [ "$PUBLISH_NPM" -eq 1 ]; then
  # shellcheck disable=SC2016  # Markdown backticks, not command substitution
  {
    printf '\n### Install\n\n'
    printf 'Needs Node.js %s or newer. An MCP client can start the server with `npx -y %s`.\n' "$MIN_NODE" "$NAME"
    printf 'To install the `%s` command instead:\n\n' "${COMMAND:-$NAME}"
    printf '```bash\nnpm install -g %s@%s\n```\n' "$NAME" "$VERSION"
  } >> "$NOTES"
elif [ "$ATTACH_TARBALL" -eq 1 ]; then
  if [ -n "$SLUG" ]; then
    REPO_URL="https://github.com/$SLUG"
  else
    REPO_URL="$(gh repo view --json url --jq .url 2>/dev/null || true)"
  fi
  if [ -n "$REPO_URL" ]; then
    # shellcheck disable=SC2016  # Markdown backticks, not command substitution
    {
      printf '\n### Install\n\n'
      printf 'With Node.js %s or newer:\n\n' "$MIN_NODE"
      printf '```bash\nnpm install -g %s/releases/download/%s/%s\n```\n\n' "$REPO_URL" "$TAG" "$TARBALL_NAME"
      printf 'This installs the `%s` command.\n' "${COMMAND:-$NAME}"
    } >> "$NOTES"
  fi
fi

# ---------------------------------------------------------------------------
# Push, publish, tag, release
# ---------------------------------------------------------------------------

if [ "$ASSUME_YES" -eq 0 ] && [ "$DRY_RUN" -eq 0 ]; then
  printf '\nAbout to:\n'
  printf '  - push %s to %s%s\n' "$BRANCH" "$REMOTE" "${SLUG:+ (github.com/$SLUG)}"
  if [ "$PUBLISH_NPM" -eq 1 ] && [ "$ON_NPM" -eq 0 ]; then
    printf '  - publish %s@%s to npm as %s (this cannot be undone)\n' "$NAME" "$VERSION" "$NPM_USER"
  fi
  printf '  - tag %s and create the GitHub release%s\n' "$TAG" "$([ "$DRAFT" -eq 1 ] && printf ' as a draft')"
  printf 'Continue? [y/N] '
  read -r ANSWER || ANSWER=""
  case "$ANSWER" in
    y|Y|yes|YES) ;;
    *) die "aborted; nothing was pushed or published" ;;
  esac
fi

info "Pushing $BRANCH"
run git push "$REMOTE" "$BRANCH"

# npm comes before the tag: if npm refuses the package, nothing is tagged yet
# and the fix can be committed and released under the same version.
if [ "$PUBLISH_NPM" -eq 1 ]; then
  if [ "$ON_NPM" -eq 1 ]; then
    info "$NAME@$VERSION is already on npm"
  else
    info "Publishing $NAME@$VERSION to npm"
    set -- npm publish "$TARBALL" --access public --ignore-scripts
    [ -n "$OTP" ] && set -- "$@" --otp "$OTP"
    run "$@"
  fi
fi

if [ "$TAG_EXISTS" -eq 1 ]; then
  info "Tag $TAG already exists on this commit"
else
  info "Tagging $TAG"
  run git tag -a "$TAG" -m "$NAME $TAG"
fi
run git push "$REMOTE" "refs/tags/$TAG"

[ "$ATTACH_TARBALL" -eq 1 ] || TARBALL=""
if gh release view "$TAG" ${SLUG:+--repo "$SLUG"} >/dev/null 2>&1; then
  info "GitHub release $TAG already exists"
  if [ -n "$TARBALL" ]; then
    run gh release upload "$TAG" "$TARBALL" --clobber ${SLUG:+--repo "$SLUG"}
  fi
else
  info "Creating GitHub release $TAG"
  set -- gh release create "$TAG" --verify-tag --title "$TAG" --notes-file "$NOTES"
  [ -n "$SLUG" ] && set -- "$@" --repo "$SLUG"
  [ "$DRAFT" -eq 1 ] && set -- "$@" --draft
  [ -n "$TARBALL" ] && set -- "$@" "$TARBALL"
  run "$@"
fi

if [ "$DRY_RUN" -eq 1 ]; then
  info "Dry run complete. The release notes would be:"
  sed 's/^/    | /' "$NOTES"
else
  info "Done: $(gh release view "$TAG" ${SLUG:+--repo "$SLUG"} --json url --jq .url 2>/dev/null || printf '%s released' "$TAG")"
  if [ "$DRAFT" -eq 1 ]; then
    note "it is a draft; publish it with: gh release edit $TAG --draft=false"
  fi
  if [ "$PUBLISH_NPM" -eq 1 ]; then
    case "$NPM_REGISTRY" in
      *registry.npmjs.org*) note "npm: https://www.npmjs.com/package/$NAME" ;;
      *) note "npm: $NAME@$VERSION on $NPM_REGISTRY" ;;
    esac
  fi
fi
