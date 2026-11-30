#!/usr/bin/env bash
# Raises, in the working tree, the requirement a package of this repository
# has on another one to the version that one was last released at, and
# prints the commit message of the change: the pull request's title, an
# empty line and its description. It prints nothing when every requirement
# already admits what is released, or waits for its tag or its registry.
#
# A dependent is released against what its consumers resolve, so it cannot
# require a version before that version is released, and it reaches its own
# release only through a commit that raises the requirement. This script
# makes that commit's change:
#
#   eval       -> sdks/go                 go.mod
#   sdks/go    -> sdks/go-openfeature     go.mod
#   sdks/ruby  -> sdks/ruby-openfeature   flagnetic-openfeature.gemspec
#   sdks/dart  -> sdks/flutter            pubspec.yaml
#
# It reads the released versions from the manifest release-please keeps and
# the present requirements from the tree, never from the run that calls it,
# so any run reaches the same result and one that runs again, or after
# another, changes nothing more.
#
# A version is required only once its registry serves it: a requirement on
# a version the registry does not hold fails every check of the pull request
# that carries it. A Go module is served from its tag. A gem or a pub
# package whose registry does not list the version yet is left alone and
# said so: it waits for its publishing job, and the run that publishes it
# calls this script again. --wait names a version the caller has just
# published; a registry's index can trail an upload, so that version is
# asked for again until it is listed, and the script fails when it never is.
#
# The Go module proxy and the checksum database can also trail a new tag, so
# resolving a module is tried again before it fails.
set -euo pipefail

usage="usage: bump-released-requirements.sh [--wait <package>=<version>]..."
waits=""
while (($#)); do
  case "$1" in
    --wait)
      [[ "${2:-}" =~ ^[a-z/-]+=[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "$usage" >&2; exit 2; }
      waits+="$2"$'\n'
      shift 2
      ;;
    *) echo "$usage" >&2; exit 2 ;;
  esac
done

root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$root"
manifest=.release-please-manifest.sdks.json
prefix=github.com/azverinus/flagnetic/
attempts="${BUMP_ATTEMPTS:-10}"
pause="${BUMP_PAUSE:-30}"

scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
: > "$scratch/raised"

note() { echo "$*" >&2; }
fail() { echo "$*" >&2; exit 1; }

# Runs a command until it succeeds, at most $attempts times.
retry() {
  local n=1
  until "$@"; do
    ((n < attempts)) || return 1
    n=$((n + 1))
    note "trying again in ${pause}s ($n of $attempts)"
    sleep "$pause"
  done
}

# The released version of a package, which is always X.Y.Z here: nothing in
# this repository is released as a prerelease.
released() {
  local version
  version="$(jq -r --arg p "$1" '.[$p] // empty' "$manifest")"
  [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "$manifest holds no X.Y.Z version of $1"
  echo "$version"
}

# Whether version $1 is older than version $2.
older() {
  [[ "$1" != "$2" && "$(printf '%s\n%s\n' "$1" "$2" | sort -t. -k1,1n -k2,2n -k3,3n | head -n 1)" == "$1" ]]
}

# The first version of the minor a version belongs to: the floor of a
# requirement that admits that minor. 0.0.Z has no minor to admit, so it is
# its own floor.
floor_of() {
  local major minor patch
  IFS=. read -r major minor patch <<< "$1"
  if ((major == 0 && minor == 0)); then echo "$1"; else echo "$major.$minor.0"; fi
}

# The first version a requirement with floor $2 no longer admits. A gem's
# `~> X.Y.Z` admits the patches of X.Y; pub's `^X.Y.Z` admits everything
# before the next breaking version, which below 1.0.0 is the next minor and
# below 0.1.0 the next patch.
ceiling_of() {
  local major minor patch
  IFS=. read -r major minor patch <<< "$2"
  case "$1" in
    tilde) echo "$major.$((minor + 1)).0" ;;
    caret)
      if ((major > 0)); then echo "$((major + 1)).0.0"
      elif ((minor > 0)); then echo "0.$((minor + 1)).0"
      else echo "0.0.$((patch + 1))"; fi
      ;;
  esac
}

# Whether a registry lists a version of a package. Only its answer that the
# package or the version is not there means no; any other failure to ask
# fails the script, and so does an answer that does not come within a
# minute: the run holds the one slot every writer of the branch shares, so
# a registry that hangs must not hold it for hours.
listed() {
  local registry="$1" package="$2" version="$3" url status
  case "$registry" in
    # The index Bundler resolves from: one line per version.
    RubyGems) url="https://rubygems.org/info/$package" ;;
    pub.dev) url="https://pub.dev/api/packages/$package" ;;
  esac
  status="$(curl -sS --max-time 60 -o "$scratch/answer" -w '%{http_code}' "$url")"
  case "$status" in
    200) ;;
    404) return 1 ;;
    *) fail "$registry answered $status for $package" ;;
  esac
  case "$registry" in
    RubyGems) awk -v v="$version" '$1 == v { found = 1 } END { exit !found }' "$scratch/answer" ;;
    pub.dev) jq -e --arg v "$version" 'any(.versions[]; .version == $v)' "$scratch/answer" > /dev/null ;;
  esac
}

# Whether a requirement on the released version of a package can be
# resolved from its registry now.
served() {
  local registry="$1" package="$2" component="$3" version="$4"
  if grep -qxF "$component=$version" <<< "$waits"; then
    retry listed "$registry" "$package" "$version" ||
      fail "$registry does not list $package $version, which this run published"
    return
  fi
  if ! listed "$registry" "$package" "$version"; then
    note "$registry does not list $package $version yet: the requirement on $component is left as it is"
    return 1
  fi
}

# "<dependent> <dependency> <version> <previous requirement>" for the
# description, and for the title's scope and summary.
raised() { echo "$*" >> "$scratch/raised"; }

# A Go module requires the tag itself. The requirement is written first and
# go mod tidy then resolves it, through check-tidy.sh, which also tidies a
# module that requires an unreleased one of this repository.
bump_go() {
  local component="$1" dir="$2" path="$prefix$1" want have
  want="$(released "$component")"
  have="$(go mod edit -json "$dir/go.mod" | jq -r --arg p "$path" '.Require[]? | select(.Path == $p) | .Version')"
  [[ "$have" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "$dir/go.mod requires $path at '$have', not at a released version"
  have="${have#v}"
  older "$have" "$want" || return 0
  if [[ -z "$(git ls-remote --tags origin "refs/tags/$component/v$want")" ]]; then
    note "$component $want is not tagged yet: the requirement of $dir is left as it is"
    return 0
  fi
  (cd "$dir" && go mod edit -require="$path@v$want")
  retry .github/scripts/check-tidy.sh "$dir" -w >&2 || fail "$dir does not resolve $path v$want"
  raised "$dir $component $want $have"
}

# A gem or a pub package requires a range, and the requirement is raised
# only when the released version has left it: a release inside the range
# reaches the dependent's users with no change here. Neither dependent
# commits a lock file, so the manifest is all there is to change.
#   $1 component   $2 dependent   $3 file   $4 registry   $5 package
#   $6 kind of range   $7 the requirement as an extended regular expression
#   with the floor as its one group   $8 the same as a printf format
bump_range() {
  local component="$1" dir="$2" file="$2/$3" registry="$4" package="$5" kind="$6" pattern="$7" format="$8"
  local want have floor
  want="$(released "$component")"
  have="$(sed -nE "s/^${pattern}\$/\\1/p" "$file")"
  [[ "$have" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "$file has no requirement on $package this script can read"
  older "$want" "$(ceiling_of "$kind" "$have")" && return 0
  served "$registry" "$package" "$component" "$want" || return 0
  floor="$(floor_of "$want")"
  # shellcheck disable=SC2059 # the format is one of this script's own, below
  sed -E "s/^${pattern}\$/$(printf "$format" "$floor")/" "$file" > "$scratch/file"
  cat "$scratch/file" > "$file"
  raised "$dir $component $want $have"
}

bump_go eval sdks/go
bump_go sdks/go sdks/go-openfeature
bump_range sdks/ruby sdks/ruby-openfeature flagnetic-openfeature.gemspec RubyGems flagnetic tilde \
  '  spec\.add_dependency "flagnetic", "~> ([0-9.]+)"' \
  '  spec.add_dependency "flagnetic", "~> %s"'
bump_range sdks/dart sdks/flutter pubspec.yaml pub.dev flagnetic caret \
  '  flagnetic: \^([0-9.]+)' \
  '  flagnetic: ^%s'

[[ -s "$scratch/raised" ]] || exit 0

# The end-to-end harness is released by nothing and builds in the workspace,
# but its go.mod must stay tidy against the modules it requires, and one of
# them now requires more.
e2e=""
if grep -q '^sdks/go' "$scratch/raised"; then
  retry .github/scripts/check-tidy.sh e2e -w >&2 || fail "e2e does not tidy against the raised requirements"
  git diff --quiet -- e2e || e2e=yes
fi

# One dependent gives the title its scope; several are the SDKs. The summary
# names each dependency once, and falls back to naming none when the title
# would pass the length the title check allows.
scope=sdks
if [[ "$(wc -l < "$scratch/raised")" -eq 1 ]]; then
  read -r dependent _ < "$scratch/raised"
  scope="sdk-${dependent#sdks/}"
fi
summary="require $(awk '!seen[$2]++ { print $2 " " $3 }' "$scratch/raised" |
  awk '{ item[NR] = $0 } END { for (i = 1; i <= NR; i++) printf "%s%s", item[i], (i == NR ? "" : (i == NR - 1 ? " and " : ", ")) }')"
if ((${#summary} > 72)); then summary="require the released evaluator and SDKs"; fi

echo "deps($scope): $summary"
echo
echo "Raises each requirement on a package of this repository to the version last released, so that the next release pull request of the SDKs holds the dependents:"
echo
while read -r dependent component want have; do
  echo "- \`$dependent\` requires \`$component\` $want (it required $have)"
done < "$scratch/raised"
if [[ -n "$e2e" ]]; then echo "- \`e2e\` is tidied against them"; fi
