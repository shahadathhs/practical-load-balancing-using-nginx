#!/usr/bin/env bash
# ── First-time setup ─────────────────────────────────────────────────
# Verifies global prerequisites, installs workspace dependencies, seeds
# the active config, and starts the lab stack (three backends + nginx).
#
# Global prerequisites this script checks for:
#   git, make, curl, docker (with a running daemon), node (≥ 20), pnpm
#
# Node is only needed for the workspace tooling (lint/format) — the
# backends themselves run inside node:22-alpine containers.
#
# OS behavior (detected via uname):
#   macOS   — auto-installs node via brew, pnpm via corepack
#   Linux   — checks everything; prints exact install commands for
#             anything missing (never runs sudo on its own)
#   Windows — run from WSL2, or Git Bash: checks still work, hints
#             point to winget/choco/scoop; WSL2 is recommended
#
#   ./scripts/setup.sh        (or: make setup)
set -euo pipefail

GREEN='\033[0;32m'; RED='\033[0;31m'; DIM='\033[2m'; NC='\033[0m'
have() { command -v "$1" >/dev/null 2>&1; }
ok()   { printf "  ${GREEN}✓${NC} %s\n" "$1"; }
miss() { printf "  ${RED}✗${NC} %s\n" "$1"; }
hint() { printf "    ${DIM}→ %s${NC}\n" "$1"; }

OS="$(uname -s)"
case "$OS" in
  Darwin)      PLATFORM="macos" ;;
  Linux)       PLATFORM="linux" ;;
  MINGW*|MSYS*|CYGWIN*)
               PLATFORM="windows" ;;
  *)           PLATFORM="unknown" ;;
esac
echo "Detected platform: $PLATFORM"
if [ "$PLATFORM" = "windows" ]; then
  hint "Windows works best via WSL2 (recommended) — https://learn.microsoft.com/windows/wsl/"
fi

echo "Checking prerequisites…"

# ── git (the husky hooks install into .git) ───────────────────────────
if have git; then ok "git $(git --version | cut -d' ' -f3)"; else
  miss "git"
  case "$PLATFORM" in
    macos)   hint "xcode-select --install" ;;
    linux)   hint "sudo apt install git  # or: sudo dnf install git" ;;
    windows) hint "winget install Git.Git  # or: choco install git" ;;
  esac
  exit 1
fi

# ── make ──────────────────────────────────────────────────────────────
if have make; then ok "make"; else
  miss "make"
  case "$PLATFORM" in
    macos)   hint "xcode-select --install" ;;
    linux)   hint "sudo apt install build-essential  # or: sudo dnf install make" ;;
    windows) hint "install via WSL2, or: choco install make" ;;
  esac
  exit 1
fi

# ── curl (the probe tool) ─────────────────────────────────────────────
if have curl; then ok "curl $(curl --version | head -1 | cut -d' ' -f2)"; else
  miss "curl"
  case "$PLATFORM" in
    macos)   hint "curl ships with macOS — check your PATH" ;;
    linux)   hint "sudo apt install curl  # or: sudo dnf install curl" ;;
    windows) hint "curl ships with Windows 10+ — or: choco install curl" ;;
  esac
  exit 1
fi

# ── Homebrew (auto-install path — macOS, or Linux if brew is present) ─
BREW=""
if have brew; then BREW="yes"; ok "brew (auto-install available)"; fi

# ── Node.js ≥ 20 (tooling only — backends run in containers) ──────────
if have node; then
  NODE_MAJOR="$(node -v | sed 's/v\([0-9]*\).*/\1/')"
  if [ "$NODE_MAJOR" -ge 20 ]; then ok "node $(node -v)"; else
    miss "node ≥ 20 required (found $(node -v))"
    hint "upgrade via https://nodejs.org/ or your version manager (nvm/fnm)"
    exit 1
  fi
elif [ -n "$BREW" ]; then
  echo "  … installing node via brew"
  brew install node >/dev/null && ok "node $(node -v) (installed)"
else
  miss "node"
  case "$PLATFORM" in
    linux)   hint "sudo apt install nodejs  # or via nvm: https://github.com/nvm-sh/nvm" ;;
    windows) hint "winget install OpenJS.NodeJS.LTS  # or: choco install nodejs-lts" ;;
    *)       hint "https://nodejs.org/en/download" ;;
  esac
  exit 1
fi

# ── pnpm (via corepack, pinned by the packageManager field) ───────────
if have pnpm; then ok "pnpm $(pnpm --version)"
elif corepack --version >/dev/null 2>&1; then
  echo "  … activating pnpm via corepack"
  corepack enable >/dev/null 2>&1 || true
  corepack install >/dev/null 2>&1 || npm install -g pnpm@10 >/dev/null
  ok "pnpm $(pnpm --version)"
else
  miss "pnpm"
  hint "npm install -g pnpm@10"
  exit 1
fi

# ── Docker (the whole lab runs in compose — never auto-installed) ─────
if have docker; then ok "docker $(docker --version | cut -d' ' -f3 | tr -d ',')"; else
  miss "docker"
  case "$PLATFORM" in
    macos|windows) hint "https://www.docker.com/products/docker-desktop/" ;;
    linux)         hint "https://docs.docker.com/engine/install/" ;;
  esac
  exit 1
fi
if ! docker info >/dev/null 2>&1; then
  miss "docker daemon is not running"
  hint "start Docker Desktop (macOS/Windows) or: sudo systemctl start docker (Linux)"
  exit 1
fi

# ── Repo, dependencies, stack ─────────────────────────────────────────
# husky's hooks install into .git — init the repo if it isn't one yet.
# No commits are made here; committing stays yours.
if ! git rev-parse --git-dir >/dev/null 2>&1; then
  echo "Initializing git repository (needed for the husky hooks — no commits made)…"
  git init >/dev/null
fi

echo "Installing workspace dependencies…"
pnpm install

echo "Seeding the active config (step 01)…"
test -f conf.d/biryani.conf || cp steps/01-round-robin.conf conf.d/biryani.conf

echo "Starting the lab stack (three backends + load balancer)…"
docker compose up -d

echo "Waiting for the load balancer…"
for _ in $(seq 1 30); do
  curl -sf -o /dev/null http://localhost:8080 && break || sleep 1
done
curl -sf -o /dev/null http://localhost:8080 || {
  miss "the load balancer did not come up"
  hint "docker compose logs lb"
  exit 1
}

echo ""
printf "${GREEN}Setup complete.${NC}\n"
echo "  The one door    : http://localhost:8080  (nginx → api1 / api2 / api3)"
echo "  First probe     : for i in \$(seq 1 6); do curl -s localhost:8080; done"
echo "  Next step       : make step s=steps/02-shared-zone.conf   (or just s=2)"
echo "  Full walkthrough: docs/LAB.md"
