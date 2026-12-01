<div align="center">

# practical-load-balancing-using-nginx

**A load balancer you can actually watch work.**

Three backends. One Nginx. Eight configs you hot-swap while it runs —
round robin, weights, least connections, sticky sessions, failover,
timeouts, rate limiting — live, in Docker Compose, under your own curls.

📚 **[Practical Load Balancing with Nginx: A Lab You Can Watch Work](https://medium.com/@shahadathhs/practical-load-balancing-with-nginx-a-lab-you-can-watch-work-07aad228c520)**: the Medium article written from this lab

[![CI](https://github.com/shahadathhs/practical-load-balancing-using-nginx/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/shahadathhs/practical-load-balancing-using-nginx/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![nginx](https://img.shields.io/badge/nginx-1.31-009639?logo=nginx)](https://nginx.org)
[![Code Style: Prettier](https://img.shields.io/badge/code_style-prettier-ff69b4.svg)](prettier.config.mjs)

[Quick start](#-quick-start) · [Step gallery](#-step-gallery) ·
[Walkthrough](docs/LAB.md) · [Concepts](docs/BASICS.md) ·
[Troubleshooting](docs/TROUBLESHOOTING.md) ·
[Article](https://medium.com/@shahadathhs/practical-load-balancing-with-nginx-a-lab-you-can-watch-work-07aad228c520)

</div>

---

## Six curls, and a surprise

The default config is plain round robin — one request each to api1, api2,
api3, right?

```console
$ for i in $(seq 1 6); do curl -s localhost:8080; done
api1 · handled 3 requests
api1 · handled 4 requests
api1 · handled 5 requests
api1 · handled 6 requests
api1 · handled 7 requests
api1 · handled 8 requests
```

All six hit **api1**. Nginx runs one worker per CPU core, and each worker
keeps its own round-robin counter — fresh connections land on fresh
workers, which count from api1 again. One config line (`zone`) fixes it.

That's the level this lab works at: every concept becomes something you
_run, watch, and explain_ — not something you read about.

```text
                      ┌────────────┐
  requests ─────────▶ │ nginx :80  │ ──┬──▶ api1 :3000
    :8080   (the LB)  └────────────┘   ├──▶ api2 :3000    backends live on a
                                        └──▶ api3 :3000    private network —
                                                          only the LB is
                                                          reachable from outside
```

## What you'll walk away with

- **Shared state** — why round robin scrambles across workers, and what a
  shared `zone` actually does
- **Algorithm trade-offs** — when `least_conn` beats weighted round robin
  (measured: 6.1s → 2.1s for the same workload)
- **Sticky sessions** via cookie hashing — and the uneven spread you pay
  for them
- **Failover in both failure modes** — a dead backend (connection refused)
  and a hung one (timeout) — customers still get 200s
- **Idempotency, live** — nginx retries your timed-out GETs but never your
  POSTs; watch the 504 happen
- **Rate limiting** — a token bucket whose arithmetic (11 pass, 19
  rejected) matches the theory to the request

## 🚀 Quick start

```bash
git clone https://github.com/shahadathhs/practical-load-balancing-using-nginx.git
cd practical-load-balancing-using-nginx

make setup          # prerequisites + deps + the stack, up and answering
make step s=4       # hot-swap the live nginx config… and probe it:
time (seq 1 30 | xargs -P 4 -I{} curl -s localhost:8080 | cut -d' ' -f1 | sort | uniq -c)
```

Requirements: **Docker** and **curl**. Node/pnpm are only needed for the
repo's own lint/format tooling — the backends run inside
`node:26-alpine` containers. `make setup` is OS-aware (macOS auto-installs,
Linux prints exact commands, Windows → WSL2).

## 🧪 Step gallery

Eight self-contained configs in [`steps/`](steps/) — each one a complete
nginx config with its probe commands and expected outcome in the header.
Switch live; the running load balancer is never restarted.

| #   | Step                  | `make step s=…` | What you'll see                                         |
| --- | --------------------- | --------------- | ------------------------------------------------------- |
| 01  | [Round robin][s1]     | `s=1`           | the default algorithm — and the per-worker surprise     |
| 02  | [Shared zone][s2]     | `s=2`           | `zone` shares the counter → true rotation               |
| 03  | [Weight][s3]          | `s=3`           | `weight=3` → a 6/2/2 split over ten requests            |
| 04  | [least_conn][s4]      | `s=4`           | slow api1: RR queues ~6s, least_conn finishes ~2s       |
| 05  | [Sticky hash][s5]     | `s=5`           | same cookie → same backend (and hash's uneven spread)   |
| 06  | [Failover][s6]        | `s=6`           | stop api2 → all 200s; hung api1 → GET retried, POST 504 |
| 07  | [Rate limit][s7]      | `s=7`           | 30 parallel curls → 11 × 200, 19 × 429, exactly         |
| 08  | [Forward headers][s8] | `s=8`           | the backend learns the real client (X-Forwarded-For)    |

[s1]: steps/01-round-robin.conf
[s2]: steps/02-shared-zone.conf
[s3]: steps/03-weight.conf
[s4]: steps/04-least-conn.conf
[s5]: steps/05-hash-sticky.conf
[s6]: steps/06-failover.conf
[s7]: steps/07-rate-limit.conf
[s8]: steps/08-forward-headers.conf

**The walkthrough with real captured output for every step is
[docs/LAB.md](docs/LAB.md).**

Beyond config switching, the backends are controllable on purpose:

```bash
make slow api=api1 ms=2000    # a deliberately slow backend  (steps 04, 06)
make stop s=api2              # a dead backend               (step 06)
make start s=api2             # …and it's back
```

## 🔁 How switching works

nginx loads every `*.conf` in `/etc/nginx/conf.d` — [`conf.d/`](conf.d) is
bind-mounted there and holds exactly one active file, `biryani.conf`.
[`make step s=…`](scripts/step.sh) then:

1. **copies** the chosen step over `conf.d/biryani.conf`,
2. **validates** — `nginx -t`; a rejected config never reaches the running
   nginx (the previous step stays active),
3. **reloads** — `nginx -s reload`: new workers get the new config,
   in-flight requests finish on the old one, no dropped connections.

The active config and the delay overrides are runtime state — gitignored,
so `git status` stays clean while you experiment, and `make up` re-seeds
step 01 from scratch.

## ⚙️ Commands

| Make                        | What it does                                    |
| --------------------------- | ----------------------------------------------- |
| `make setup`                | first-time: prerequisites + deps + stack        |
| `make up` / `make down`     | start / stop the lab                            |
| `make step s=…`             | switch the active step (full path or `s=3`)     |
| `make reset`                | back to step 01                                 |
| `make stop s=api2`          | stop one backend (failover demo)                |
| `make start s=api2`         | start it again                                  |
| `make slow api=… ms=…`      | artificial backend delay (`make normal` undoes) |
| `make logs s=lb`            | tail a service's logs                           |
| `make lint` / `make format` | oxlint + prettier                               |
| `make validate-confs`       | `nginx -t` over every step config               |
| `make check`                | all quality gates (the CI gate)                 |
| `make help`                 | list all targets                                |

## 📁 Repo layout

```
practical-load-balancing-using-nginx/
├── api/              # server.js — the one backend file (identity via NAME env)
├── conf.d/           # the ACTIVE config (biryani.conf — generated, gitignored)
├── steps/            # the lab: 8 self-contained nginx configs, numbered
├── scripts/          # step.sh (switch+reload) · slow.sh (delay) · setup.sh
├── compose.yaml      # api1–api3 (no published ports) + lb (:8080)
├── docs/             # BASICS · LAB · SYSTEM-DESIGN · NETWORKING · TROUBLESHOOTING · PRODUCTION
├── blog/             # the Medium article kit: draft.md + generate-images.mjs (sketch PNGs)
└── .github/          # CI: lint + nginx -t on every config + live stack smoke
```

## 📚 Docs

| Doc                                                | Contents                                         |
| -------------------------------------------------- | ------------------------------------------------ |
| [docs/LAB.md](docs/LAB.md)                         | the full walkthrough — every step, real output   |
| [docs/BASICS.md](docs/BASICS.md)                   | LB anatomy, L4 vs L7, algorithms, health, tokens |
| [docs/SYSTEM-DESIGN.md](docs/SYSTEM-DESIGN.md)     | NFRs, estimation, latency/throughput, the nines  |
| [docs/NETWORKING.md](docs/NETWORKING.md)           | TCP/UDP, HTTP/1.1→3, push, gateway vs LB         |
| [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) | symptom → cause → fix                            |
| [docs/PRODUCTION.md](docs/PRODUCTION.md)           | what changes between this lab and real traffic   |

## 🏆 Challenges

After the eight steps, three extensions (all against your own stack):

1. **A fourth backend** — add `api4` (compose + config), keep
   `hash … consistent`, and count how many customers switch servers.
2. **A backup server** — `server api3:3000 backup;`: does api3 get any
   traffic while api1/api2 are up? What if you stop both?
3. **Rate limit by API key** — swap `$binary_remote_addr` for
   `$http_x_api_key` and give two clients separate buckets.

## 🤝 Contributing

PRs and issues are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) to get
started, and open an issue first for bigger step ideas. CI must stay green:
it lints, validates every step config with `nginx -t`, and smoke-tests the
live stack on every push.

## 🙏 Acknowledgements

- [nginx](https://nginx.org) — the [load-balancing
  docs](https://nginx.org/en/docs/http/load_balancing.html) behind every
  step in this lab
- [Docker](https://www.docker.com/) — the whole lab is one
  `docker compose up`
- [SystemFlow](https://systemflow.dev/) — system design in Bangla through
  real-world case studies: scalability, load balancing, caching, sharding,
  message queues, and distributed systems; the course's third module
  (load balancing) is the foundation this lab is built on

## 📄 License

[MIT](LICENSE) © shahadathhs
