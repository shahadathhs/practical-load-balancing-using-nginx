# Troubleshooting

Every symptom below is reachable in this lab on purpose. Find what you're
seeing, then the cause. The two universal first moves:

```sh
docker compose ps
docker compose logs lb
```

## 502 Bad Gateway — `connect() failed (111: Connection refused)`

The backend machine was reached, but nothing listens on that port.

- **Wrong port in the upstream?** The lab's backends listen on `3000` —
  check the `server apiN:3000` lines in the active step.
- **Backend crashed?** `docker compose logs api1` — if the process died,
  the container shows it.
- **All backends like this** → nginx has nobody to send to; every request
  502s.

## 504 Gateway Timeout

The backend accepted the connection but never answered within the budget.

- Is a delay experiment still active? `ls compose.override.yaml` — a
  `DELAY_MS: "30000"` plus step 06's `proxy_read_timeout 3s` is exactly a
  504 machine.
- **A POST that got 504 while GETs pass** is not a fault: nginx refuses to
  retry non-idempotent requests (see [BASICS.md](BASICS.md)). Run the
  request again — which backend it lands on is round-robin luck.

## All requests land on one server

- **Round robin without a zone** (step 01): each worker process counts
  from api1 on its own. Switch to step 02 (`make step s=2`).
- **ip_hash or `hash` with few keys** (step 05): with one client IP or
  four cookies, uneven is normal — it's a hash, not a queue.
- **A benched backend** (step 06): after `max_fails` failures within
  `fail_timeout`, nginx benches it for the timeout window — the traffic
  that "disappeared" went to the survivors. It comes back by itself.

## I changed the config, nothing changed

- `nginx -t` **and** `nginx -s reload` — `make step` runs both; hand edits
  need both by hand:
  `docker compose exec lb nginx -t && docker compose exec lb nginx -s reload`
- Reload finishes in the background — `make step` already waits a second;
  when reloading by hand, pause before probing.
- Did you edit `steps/NN-*.conf`? That file isn't loaded — the _active_
  config is `conf.d/biryani.conf`. Switch to your edited step with
  `make step s=…`.

## Nginx won't start — `host not found in upstream`

At startup nginx resolves upstream server names (`api1`, `api2`, …) via
DNS; unknown names are fatal.

- A typo'd server name in a step config.
- The stack isn't up: `make up` first (compose's DNS only knows running
  compose services).
- You referenced a backend that doesn't exist yet (the `api4` challenge —
  add the compose service _before_ reloading a config that mentions it).
- It also means nginx **caches** resolved IPs at startup: auto-scaling
  fleets need reloads or a resolver-based setup — see
  [PRODUCTION.md](PRODUCTION.md).

## Some requests get 429

That's the rate limiter working (step 07): 5 r/s per client IP with a
burst of 10. Everything from one machine shares one bucket — including
your probes and your parallel curls. `limit_req_status 429` makes the
reasoning honest; without it nginx answers 503.

## Backend request counters "reset"

`make slow` / `make recreate` swap the container — a fresh backend starts
counting at 0. Expected; the walkthrough outputs show it too.

## Clean slate

```sh
make down            # stop and remove all four containers
rm -f compose.override.yaml   # any delay experiment
make up              # fresh stack, step 01 active
```
