# Load-balancing basics

The concepts behind every step in this lab — what a load balancer is, the
algorithms nginx offers, how it detects broken backends, and where the
requests really come from. The lab itself is [docs/LAB.md](LAB.md).

## What a load balancer is for

One server eventually isn't enough: too much traffic, or the need to
survive one machine dying. A load balancer sits in front of many servers
and becomes the single address customers know.

```
client ──▶ lb :8080 ──▶ api1
                 ├──▶ api2
                 └──▶ api3
```

In this lab that diagram is literal: `localhost:8080` is the only door,
and the three backends live on Docker's private compose network — no
published ports, unreachable from outside, exactly like a real private
backend fleet.

## Anatomy of a load balancer

Every load balancer — nginx, HAProxy, a cloud ELB — is the same four or
five parts. Learning to see them makes any balancer's config readable:

| Component                      | Job                                   | In this lab                                     |
| ------------------------------ | ------------------------------------- | ----------------------------------------------- |
| **Listener**                   | the door: address + port to accept on | `listen 80` (published as `localhost:8080`)     |
| **Pool** (upstream group)      | the set of backends to serve from     | `upstream biryani { server api1:3000; … }`      |
| **Scheduler**                  | which pool member gets each request   | `least_conn`, `weight=3`, `hash $cookie_sid …`  |
| **Health checker**             | who is (still) fit to receive traffic | passive: `max_fails` / `fail_timeout` + retries |
| **Session persistence** (opt.) | remember which client goes where      | `hash $cookie_sid consistent` (step 05)         |

The health checker is where products diverge: open-source nginx ships the
passive kind only (see below); nginx Plus, HAProxy and cloud balancers add
an active one that polls a health endpoint.

## L4 vs L7 — where the balancing decision happens

- **L4 (transport)** balances by connection: source/destination IP and
  port, no idea what's inside. Cheap, fast, protocol-blind.
- **L7 (application)** opens each request and reads it — URL, cookies,
  headers — then routes by content. nginx's `proxy_pass` in this lab is an
  L7 **reverse proxy**: it terminates the client connection, opens its own
  connection to a backend, forwards the HTTP request, and relays the
  answer. That's what lets step 05 route by cookie and step 07 rate-limit
  by client IP.

## The algorithms

One line in the `upstream` block swaps the strategy — that's the lab's
central trick. There is no best one; each trades fairness, session
affinity, and backend heterogeneity:

| Algorithm                | Sends each request to…                 | Weakness                                   |
| ------------------------ | -------------------------------------- | ------------------------------------------ |
| round robin (default)    | the next server in line                | blind to speed and to existing sessions    |
| round robin + `weight=N` | server N times out of every W          | you must know the capacities               |
| `least_conn`             | the server with fewest open requests   | needs bookkeeping; ties still random       |
| `hash <key> consistent`  | the server owning that key's hash      | few keys → very uneven spread              |
| `ip_hash`                | the server owning the client IP's hash | everyone behind one NAT piles onto one box |

Two properties worth internalizing:

- **Round robin is fair per request, not per work.** A 2-second backend
  and a 2-millisecond backend get the same number of requests — so the
  queue behind the slow one dictates everyone's latency (step 04 exists
  to show `least_conn` fixing exactly this).
- **Hashing buys stickiness, not balance.** Same key → same server is
  what you want for sessions, but with four users and three servers a
  3/1/0 split is perfectly normal. `consistent` (ketama) is about
  _stability_: add or remove a server and only ~1/N of keys move, instead
  of nearly all of them re-hashing.

## Stateless backends, and where the state goes

A **stateless** service keeps nothing between requests: any request can go
to any instance, and any instance can vanish without a customer noticing.
That single property is what makes the rest of this lab cheap:

- **failover** — step 06 works because there is nothing on api2 to lose
  when you `make stop s=api2`
- **scale-out** — the `api4` challenge is one compose service, because no
  instance is special
- **rolling deploys** — instances can be replaced one at a time

The state doesn't disappear; it moves:

| Where the state lives            | The lab's example                                   | Trade-off                             |
| -------------------------------- | --------------------------------------------------- | ------------------------------------- |
| with the **client** (cookies)    | step 05 routes on `sid` — backend never stores it   | only works for small, non-secret data |
| in a **shared store** (db/redis) | outside the lab, the usual answer                   | another system to run and lose        |
| **pinned to one backend**        | sticky sessions without the cookie-hash indirection | restarts hurt, spread is uneven       |

Hash-based stickiness (step 05) is the tempting middle path — and its
uneven 3/1/0 split and remapping behavior are exactly the price. The
lab's `api/server.js` is honest about its one piece of state: the
`handled` counter. It's local, for teaching, and resets when the container
recreates — a small live reminder that per-instance state is the thing
scaling erases.

## Workers and shared state

The official nginx image runs `worker_processes auto` — one worker process
per CPU core, each with its own counters. Round-robin position is such a
counter: without `zone`, every worker counts from `api1` independently,
and short-lived curl connections scatter across workers (step 01's
surprise). `zone <name> 64k` moves the upstream group's state into shared
memory — one sequence for all workers. Rate-limit buckets (step 07's
`zone=per_ip:10m`) exist for the same reason: without sharing, N workers
would each enforce the limit, multiplying it by N.

The general lesson is bigger than nginx: **state that lives in only one
process's memory becomes wrong the moment there is more than one
process.**

## Health checks: passive vs active

- **Passive (open-source nginx)** — no separate checking. Real traffic
  judges: on `connect()` failure or timeout, nginx retries the request on
  another backend (`proxy_next_upstream`) and benches the offender for
  `fail_timeout` after `max_fails` failures. Free, immediate, but the
  _first_ victim request pays the timeout.
- **Active (nginx Plus, HAProxy, Envoy, cloud LBs)** — the balancer polls
  a health endpoint (the backends here answer `/health`) and stops
  sending traffic _before_ a customer would notice.

Step 06 demonstrates the passive flavor, including its sharpest edge: a
backend that accepts connections but never answers is only caught by the
read timeout.

## Idempotency and retries

`proxy_next_upstream error timeout` retries a failed request on the next
backend — for GET. A timed-out POST is **not** retried by default: the
backend may have already written the order and merely failed to answer;
retrying could place it twice. Whether an operation is safe to repeat
(idempotent) decides whether it may be automatically retried. Watch the
504-vs-200 split between POST and GET in step 06.

## Rate limiting: the token bucket

`limit_req_zone … rate=5r/s` + `limit_req zone=per_ip burst=10 nodelay`
implements a token bucket per client:

- tokens drip in at 5/second,
- each request spends one; if none is available, up to 10 (`burst`) are
  lent instantly (`nodelay` — no queueing),
- beyond that, the request is rejected — `429`, because it's the client
  asking too much, not the server failing (nginx's default `503` says the
  wrong thing).

30 parallel requests → 11 pass (10 lent + 1 fresh token); two seconds
later the bucket refilled ~10 → 10 pass. Step 07 shows the arithmetic
land exactly.

## Common misconceptions

| Misconception                                      | Reality                                                                           |
| -------------------------------------------------- | --------------------------------------------------------------------------------- |
| "Round robin always goes api1→api2→api3 in order." | Only with a shared `zone`; per-worker counters scramble it (step 01→02).          |
| "If a server dies, customers see errors."          | nginx retries on the next backend — the lab shows six out of six 200s (step 06).  |
| "On timeout, nginx retries everything."            | Only safe (idempotent) requests — POST gets a 504, deliberately.                  |
| "Saving the config file applies it."               | `nginx -t` then `nginx -s reload` — the running config is otherwise untouched.    |
| "The backend sees the customer's IP."              | It sees the load balancer's IP; the truth travels in `X-Forwarded-For` (step 08). |
| "hash/ip_hash spreads clients evenly."             | Hashing maps keys to servers; balance is statistical, not guaranteed.             |
