#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
repo="asharca/ModalPlane"
command -v gh >/dev/null || { echo "Install GitHub CLI (gh) first." >&2; exit 1; }
gh auth status >/dev/null 2>&1 || { echo "Run gh auth login locally, then rerun this script. Do not share tokens in chat." >&2; exit 1; }
login="$(gh api user --jq .login)"
[[ "$login" == "asharca" ]] || { echo "Expected GitHub account asharca, found $login. No repository was created." >&2; exit 1; }
if gh repo view "$repo" >/dev/null 2>&1; then
  echo "$repo already exists. Stopping without modifying it." >&2; exit 1
fi
if [[ ! -d .git ]]; then
  git init --initial-branch=main
  git add -- .
  git -c user.name='ModalPlane Bootstrap' -c user.email='bootstrap@modalplane.local' commit -m 'feat: bootstrap ModalPlane multimodal task foundation'
fi
[[ "$(git rev-parse --show-toplevel)" == "$(pwd -P)" ]] || { echo "Refusing to publish from another repository." >&2; exit 1; }
[[ "$(git branch --show-current)" == "main" ]] || { echo "Switch to main before publishing." >&2; exit 1; }
[[ -z "$(git status --porcelain)" ]] || { echo "Commit or discard local changes before publishing." >&2; exit 1; }
! git remote get-url origin >/dev/null 2>&1 || { echo "origin already exists; not changing it." >&2; exit 1; }
if git ls-files | grep -Eq '(^|/)(\.env|models\.local\.json)$|\.(pem|key)$'; then
  echo "Potential credential file is tracked. Remove it before publishing." >&2; exit 1
fi
# Explicitly PRIVATE. Never force-push, overwrite a repository, or touch OcrPlane/ui.
gh repo create "$repo" --private --description 'Unified multimodal understanding and generation workspace, built with @asharca/ui.' --source=. --remote=origin --push
gh repo view "$repo" --json nameWithOwner,isPrivate,url --jq '{repository: .nameWithOwner, private: .isPrivate, url: .url}'
