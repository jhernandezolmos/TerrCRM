#!/usr/bin/env bash
# Makes the PORTABLE skills (every .claude/skills/* not starting with "terr-") available to the
# Terr coding app in every workspace, by symlinking them into its user skills folder
# (~/.config/terr/skills, XDG_CONFIG_HOME honoured). Terr-CRM-specific skills (terr-*) stay in this
# repo; Terr and Claude Code already read them from .claude/skills when this repo is the workspace.
# Idempotent. --dry-run prints what it would do. --remove deletes the links it created.
set -euo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
dest="${XDG_CONFIG_HOME:-$HOME/.config}/terr/skills"
mode="${1:-}"

[[ "$mode" == "--dry-run" ]] || mkdir -p "$dest"
for dir in "$repo"/.claude/skills/*/; do
  name="$(basename "$dir")"
  [[ "$name" == terr-* ]] && continue
  link="$dest/$name"
  if [[ "$mode" == "--remove" ]]; then
    [[ -L "$link" ]] && rm "$link" && echo "removed $link"
    continue
  fi
  if [[ -e "$link" && ! -L "$link" ]]; then
    echo "skip $name: $link exists and is not a link (yours?)" >&2
    continue
  fi
  if [[ "$mode" == "--dry-run" ]]; then echo "would link $link -> ${dir%/}"; continue; fi
  ln -sfn "${dir%/}" "$link"
  echo "linked $name"
done
