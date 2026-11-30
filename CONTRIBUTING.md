# Contributing

Thanks for helping improve this repo! PRs and issues are welcome.

## Prerequisites

Global tools: Docker (running), Node.js ≥ 20 + pnpm 10, curl, git, Make.
Run **`make setup`** ([scripts/setup.sh](scripts/setup.sh)) — it's OS-aware:
macOS auto-installs missing node via brew and pnpm via corepack; Linux
prints exact install commands for anything missing; Windows should use
WSL2 (Git Bash works for the checks). Manual install commands are in the
[README](README.md#prerequisites).

The entire lab (backends + load balancer) runs in Docker Compose:
`make up` starts it, and the one door is http://localhost:8080.

## Setup

```bash
git clone https://github.com/shahadathhs/practical-load-balancing-using-nginx.git
cd practical-load-balancing-using-nginx
make setup
make step s=1
```

## Making changes

1. Create a branch from `main`.
2. Make your change — see the conventions below.
3. Run the quality gates and one real step switch:

   ```bash
   pnpm lint
   make validate-confs
   make step s=steps/02-shared-zone.conf
   for i in $(seq 1 6); do curl -s localhost:8080; done
   ```

4. Open a PR against `main` (the template guides the description). CI must
   pass.

## Conventions

- New experiments are new **self-contained step files**:
  `steps/NN-name.conf` (complete nginx config, numbered in teaching order).
  The header comment explains the directive, the probe commands, and the
  expected outcome — mirror the existing steps.
- Never commit `conf.d/biryani.conf` or `compose.override.yaml` — they are
  generated runtime state (gitignored). Switch configs with
  `make step s=…`, slow backends with `make slow api=… ms=…`.
- `api/server.js` stays dependency-free plain Node; identity and behavior
  come from env vars (`NAME`, `DELAY_MS`), set per service in compose.yaml.
- Backends never get published ports — only the load balancer (`:8080`).
- Formatting/lint: prettier (double quotes, width 100) + oxlint — just run
  `pnpm format` before committing. nginx confs are hand-formatted,
  4-space indented, and validated by `make validate-confs` instead.
- Commits: conventional style (`feat:`, `fix:`, `chore:`, `docs:`) —
  enforced by commitlint via the husky `commit-msg` hook. The
  `pre-commit` hook runs lint-staged (oxlint + prettier) on staged files
  automatically.

## Reporting bugs / requesting steps

Open an issue — templates are provided for both. Include the step name, the
probe output, and your `make version` / Docker version.
