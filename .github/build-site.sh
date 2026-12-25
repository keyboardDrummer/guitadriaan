#!/usr/bin/env bash
# Assembles the website in an empty folder: main at the root, and every open pull request
# from this repository under pr/<number>/. Prints the numbers that got a preview.
# Usage: GITHUB_REPOSITORY=owner/name GH_TOKEN=... build-site.sh <output folder>
set -euo pipefail
out=$1
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

add() { # branch, output folder
  rm -rf "$work/src"
  git -c credential.helper= -c credential.helper='!gh auth git-credential' \
    clone -q --depth 1 --branch "$1" "https://github.com/${GITHUB_REPOSITORY}.git" "$work/src" || return 1
  test -f "$work/src/index.html" || return 1
  rm -rf "$work/src/.git" "$work/src/.github" "$work/src/test" "$work/src/pr"
  mkdir -p "$2" && cp -R "$work/src/." "$2"
}

add main "$out"
gh api --paginate "repos/${GITHUB_REPOSITORY}/pulls?state=open&per_page=100" \
  --jq ".[] | select(.head.repo.full_name == \"${GITHUB_REPOSITORY}\") | \"\(.number) \(.head.ref)\"" > "$work/prs"
built=()
while read -r number ref; do
  if add "$ref" "$out/pr/$number"; then
    built+=("$number")
  else
    echo "::warning::Could not make a preview of pull request #$number" >&2
  fi
done < "$work/prs"
echo "${built[*]}"
