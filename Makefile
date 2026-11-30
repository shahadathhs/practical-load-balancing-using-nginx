# ── practical-load-balancing-using-nginx Makefile ────────────────────
# Run `make` (or `make help`) to list all targets.
#
# The lab: three Node backends + one nginx load balancer (compose.yaml),
# driven by switchable configs in steps/. Switch with `make step` —
# never by hand-editing conf.d/.

.DEFAULT_GOAL := help

# nginx image for config validation — read from compose.yaml so it can
# never drift from the image the lab actually runs (dependabot bumps it).
NGINX_IMAGE := $(shell grep -oE 'nginx:[0-9.]+-alpine' compose.yaml | head -1)

.PHONY: help setup install up down ps stop start slow normal recreate step reset logs lint format format-check validate-confs check version

help: ## Show this help
	@awk 'BEGIN {FS = ":.*## "} /^[a-zA-Z_-]+:.*## / \
	  {printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}' $(MAKEFILE_LIST)

# ── Setup ─────────────────────────────────────────────────────────────

install: ## Install workspace dependencies (pnpm)
	pnpm install

setup: ## First-time setup: prerequisites, deps, and the lab stack
	@./scripts/setup.sh

up: ## Start the lab stack (seeds conf.d/biryani.conf from step 01 if missing)
	@test -f conf.d/biryani.conf || cp steps/01-round-robin.conf conf.d/biryani.conf
	docker compose up -d

down: ## Stop the lab stack and remove the containers
	docker compose down

ps: ## Show the lab stack status
	docker compose ps

# ── Load-balancer experiments ────────────────────────────────────────

step: ## Switch the active step: make step s=steps/03-weight.conf (or s=3)
	@test -n "$(s)" || { echo 'Usage: make step s=steps/03-weight.conf  (or just s=3)'; exit 1; }
	./scripts/step.sh "$(s)"

reset: ## Reset the active config back to step 01 (round robin)
	./scripts/step.sh steps/01-round-robin.conf

stop: ## Stop one backend (failover demo): make stop s=api2
	@test -n "$(s)" || { echo 'Usage: make stop s=api2'; exit 1; }
	docker compose stop "$(s)"

start: ## Start a stopped backend: make start s=api2
	@test -n "$(s)" || { echo 'Usage: make start s=api2'; exit 1; }
	docker compose start "$(s)"

slow: ## Make a backend artificially slow: make slow api=api1 ms=2000
	@test -n "$(api)" && test -n "$(ms)" || { echo 'Usage: make slow api=api1 ms=2000'; exit 1; }
	./scripts/slow.sh "$(api)" "$(ms)"

normal: ## Restore a backend to normal speed: make normal api=api1
	@test -n "$(api)" || { echo 'Usage: make normal api=api1'; exit 1; }
	./scripts/slow.sh "$(api)" 0

recreate: ## Force-recreate one backend (picks up env changes): make recreate s=api1
	@test -n "$(s)" || { echo 'Usage: make recreate s=api1'; exit 1; }
	docker compose up -d --force-recreate "$(s)"

logs: ## Tail a service's logs (default: lb): make logs s=api1
	docker compose logs --tail=50 $(or $(s),lb)

# ── Quality ──────────────────────────────────────────────────────────

lint: ## Lint (oxlint) + format check (prettier)
	pnpm lint

format: ## Format everything (prettier)
	pnpm format

format-check: ## Check formatting without writing (prettier)
	pnpm format:check

validate-confs: ## Validate every step config with nginx -t (needs Docker)
	@for f in steps/*.conf; do \
	  tmp=$$(mktemp -d); cp "$$f" "$$tmp/biryani.conf"; \
	  docker run --rm \
	    --add-host api1:127.0.0.1 --add-host api2:127.0.0.1 --add-host api3:127.0.0.1 \
	    -v "$$tmp":/etc/nginx/conf.d:ro \
	    $(NGINX_IMAGE) nginx -t >/dev/null 2>&1 \
	    || { echo "  ✗ invalid: $$f"; rm -rf "$$tmp"; exit 1; }; \
	  rm -rf "$$tmp"; echo "  ✓ $$f"; \
	done

check: lint validate-confs ## Run all quality gates

version: ## Print the running nginx and Docker Compose versions
	@docker compose exec lb nginx -v 2>&1 || echo "nginx: stack not running — make up"
	@docker compose version
