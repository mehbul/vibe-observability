#!/bin/sh
# Run from the repository root. Only the reviewed files below are installed.
set -eu
export DISABLE_TELEMETRY=1 DO_NOT_TRACK=1
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
npm ci --prefix tools/skills --ignore-scripts --no-audit --no-fund --cache "$stage/npm"
cli=tools/skills/node_modules/.bin/skills
install_skill() {
  repo=$1 commit=$2 skill=$3 digest=$4
  git init -q "$stage/$skill"
  git -C "$stage/$skill" fetch -q --depth=1 "https://github.com/$repo.git" "$commit"
  dir="$stage/reviewed/$skill"
  mkdir -p "$dir"
  git -C "$stage/$skill" show "FETCH_HEAD:skills/$skill/SKILL.md" > "$dir/SKILL.md"
  echo "$digest  $dir/SKILL.md" | sha256sum -c -
  if [ "$skill" = frontend-design ]; then
    git -C "$stage/$skill" show "FETCH_HEAD:skills/$skill/LICENSE.txt" > "$dir/LICENSE.txt"
    echo "0d542e0c8804e39aa7f37eb00da5a762149dc682d7829451287e11b938e94594  $dir/LICENSE.txt" | sha256sum -c -
  fi
  "$cli" add "$dir" --skill "$skill" --agent codex --copy -y
}
install_skill vercel-labs/skills 71e158fd4abf3aa2f1c9d51d06e83d74a1cfa862 find-skills c00eeea0e13e74fe4a9d84ba0a8542205a1b736d65f13134fe1a6647eb14976f
install_skill anthropics/skills c82f95bc9d46711013adb11f692bcd915f559ce0 frontend-design d91970639e9f5c37682ac7ab60094d35f1c7c1f38d731bd56396563aee10c1d3
