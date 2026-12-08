#!/bin/sh
# Run from the repository root. Only the reviewed files below are installed.
set -eu
export DISABLE_TELEMETRY=1 DO_NOT_TRACK=1
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
npm ci --prefix tools/skills --ignore-scripts --no-audit --no-fund --cache "$stage/npm"
cli=tools/skills/node_modules/.bin/skills
install_skill() {
  repo=$1 commit=$2 skill=$3
  manifest="$PWD/tools/skills/reviewed/$skill.sha256"
  git init -q "$stage/$skill"
  git -C "$stage/$skill" fetch -q --depth=1 "https://github.com/$repo.git" "$commit"
  dir="$stage/reviewed/$skill"
  mkdir -p "$dir"
  while read -r digest file; do
    mkdir -p "$dir/$(dirname "$file")"
    git -C "$stage/$skill" show "FETCH_HEAD:skills/$skill/$file" > "$dir/$file"
  done < "$manifest"
  (cd "$dir" && sha256sum -c "$manifest")
  "$cli" add "$dir" --skill "$skill" --agent codex --copy -y
}
install_skill vercel-labs/skills 71e158fd4abf3aa2f1c9d51d06e83d74a1cfa862 find-skills
install_skill anthropics/skills c82f95bc9d46711013adb11f692bcd915f559ce0 frontend-design
install_skill cloudflare/skills a1a43d22585ad23bc4e51dc45dd70be030315939 workers-best-practices
install_skill addyosmani/web-quality-skills afa8da942115f2961fdbfa80807ea0b232ff6c00 accessibility
