#!/usr/bin/env bash
# ── Switch the active lab step ───────────────────────────────────────
# Copies a steps/*.conf over conf.d/biryani.conf (the only config nginx
# loads), validates it, and hot-reloads the running load balancer:
#
#   copy → nginx -t → nginx -s reload
#
# No container restart, no dropped connections. A rejected config never
# reaches the running nginx (the previous step stays active).
#
#   scripts/step.sh steps/04-least-conn.conf   # full path
#   scripts/step.sh 4                          # or just the step number
#   make step s=steps/04-least-conn.conf       # the make wrapper (or s=4)
set -euo pipefail
shopt -s nullglob

GREEN='\033[0;32m'; RED='\033[0;31m'; DIM='\033[2m'; NC='\033[0m'
cd "$(dirname "$0")/.."

die() { printf "  ${RED}✗ %s${NC}\n" "$1" >&2; exit 1; }

# ── resolve the step file (full path or just the number) ──
[ $# -eq 1 ] || die "usage: scripts/step.sh steps/04-least-conn.conf  (or just: 4)"
STEP="$1"

if [[ "$STEP" =~ ^[0-9]+$ ]]; then
  # steps are zero-padded (01–08): 1 → 01, 10 → 10 (10# avoids octal parsing)
  padded="$(printf '%02d' "$((10#$STEP))")"
  matches=(steps/"$padded"-*.conf)
  [ ${#matches[@]} -ge 1 ] || die "no step numbered $STEP in steps/"
  [ ${#matches[@]} -eq 1 ] || die "step $STEP is ambiguous — use the full path"
  STEP="${matches[0]}"
fi
[ -f "$STEP" ] || die "no such step file: $STEP"

# ── the stack must be running (conf.d is live-mounted into nginx) ──
[ -n "$(docker compose ps --status running --quiet lb)" ] \
  || die "the load balancer is not running — start the stack first: make up"

# ── swap the active config, validating before reload ──
backup="$(mktemp)"
cp conf.d/biryani.conf "$backup"
cp "$STEP" conf.d/biryani.conf

if ! docker compose exec -T lb nginx -t; then
  cp "$backup" conf.d/biryani.conf
  rm -f "$backup"
  die "nginx rejected the new config — the previous step stays active"
fi
rm -f "$backup"

docker compose exec -T lb nginx -s reload >/dev/null
# reload finishes in the background — give the workers a beat before probing
sleep 1

printf "  ${GREEN}✓${NC} active step: %s\n" "$(basename "$STEP")"
printf "    ${DIM}→ probe: for i in \$(seq 1 6); do curl -s localhost:8080; done\n"
printf "    ${DIM}→ walkthrough and expected output: docs/LAB.md${NC}\n"
