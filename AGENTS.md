# practical-load-balancing-using-nginx — Project Agent Instructions

A hands-on Nginx load-balancing lab: three plain-Node backends and one Nginx
in Docker Compose, with the whole lab as switchable step configs in `steps/`.
Structured as a pnpm workspace (mirrors the `adda` / `k6-performance-testing`
repos' tooling). Everything load-related runs in Docker; the host only needs
the tooling.

## Structure

```
practical-load-balancing-using-nginx/
├── api/              # server.js — THE one backend file (identity via NAME env)
├── conf.d/           # the active config (biryani.conf — generated, gitignored)
├── steps/            # the lab as self-contained .conf files, numbered 01–08
├── scripts/          # step.sh (switch+reload), slow.sh (delay), setup.sh
├── compose.yaml      # api1–api3 (no published ports) + lb (:8080)
├── docs/             # BASICS, LAB, SYSTEM-DESIGN, NETWORKING, TROUBLESHOOTING, PRODUCTION
├── blog/             # the Medium article kit (draft.md, generate-images.mjs, images/)
└── .github/          # CI: lint + config validation + live stack smoke test
```

## Commands

```bash
make setup                              # first-time: prerequisites + deps + stack up
make up / make down                     # start/stop the lab
make step s=steps/04-least-conn.conf    # switch the active config (or s=4)
make slow api=api1 ms=2000              # artificial backend delay (make normal api=api1)
make stop s=api2 / make start s=api2    # failover experiments
make check                              # lint + validate all step configs
```

## Conventions

- **One active config**: nginx loads exactly `conf.d/biryani.conf`. It is
  generated state, gitignored — never hand-edit or commit it. Switch with
  `make step s=…` (copy → `nginx -t` → reload, atomically with rollback).
- **Every step file is complete and self-contained** — a full config that
  could serve alone. New experiments are new `steps/NN-name.conf` files,
  numbered in teaching order; step headers explain the directive, the probe
  commands, and the expected outcome.
- `api/server.js` stays **dependency-free plain Node** — backends run in
  `node:26-alpine` with no npm install. Configuration via env (`NAME`,
  `DELAY_MS`), never by copying the file three times.
- Backends have **no published ports** — only `lb` exposes `:8080`. Never
  publish backend ports; the private network is the point of the lab.
- Delay experiments go through `make slow api=… ms=…` (writes the gitignored
  `compose.override.yaml` and force-recreates the service), never by editing
  `compose.yaml`.
- Validate before reload: `make step` runs `nginx -t` automatically; after
  touching any conf, run `make validate-confs`.
- nginx confs use 4-space indentation and are hand-formatted (prettier
  ignores them); everything else (js/yaml/md/json) is prettier-formatted
  (semi, double quotes, width 100). Linting: oxlint, `correctness` as errors.
- Git hooks (husky): pre-commit runs lint-staged (oxlint --fix + prettier on
  staged files); commit-msg runs commitlint. Conventional commit style is
  **enforced** (`feat:`, `fix:`, `chore:`, `docs:` …).
- Docs live in `docs/`, not the repo root. The one exception is `blog/`: it
  is the Medium article kit (draft + image generator), not repo documentation.
- Never commit unless explicitly asked.

## Quality policy

- After any step-config change: `make validate-confs`, then one real
  `make step s=…` switch plus the step's probe commands (see docs/LAB.md).
- After tooling/config changes: `make check` and a smoke run — `make up`,
  then ten curls through `http://localhost:8080`, all 200.
- CI (`.github/workflows/ci.yml`) runs lint, validates every step config
  with `nginx -t`, and smoke-tests the live stack on every push/PR — keep it
  green.
