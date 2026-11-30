# Load-balancing basics — a reference, through this lab

The mechanics of every load balancer: anatomy, L4 vs L7, the algorithms,
workers and shared state, statelessness, health checks, failover and
idempotency — each with the why, the trade-offs, and where the lab makes
it concrete. Companion pages: [LAB.md](LAB.md) (the walkthrough),
[NETWORKING.md](NETWORKING.md) (transport and the API edge),
[SYSTEM-DESIGN.md](SYSTEM-DESIGN.md) (capacity and availability),
[PRODUCTION.md](PRODUCTION.md) (leaving the lab).

## 1. What a load balancer is for

One server eventually isn't enough — but "not enough" hides four distinct
problems, and the load balancer solves all four at once:

| Problem                 | Without an LB                   | With an LB                          |
| ----------------------- | ------------------------------- | ----------------------------------- |
| **Capacity**            | one box's ceiling               | traffic spread across a pool        |
| **Availability**        | the box dies → outage           | dead members skipped, service lives |
| **Maintenance**         | every deploy is downtime        | drain one member, work the others   |
| **Placement / routing** | clients must know every backend | one stable address for everyone     |

```
client ──▶ lb :8080 ──▶ api1
                 ├──▶ api2
                 └──▶ api3
```

In this lab that diagram is literal: `localhost:8080` is the only door,
and the three backends live on Docker's private compose network — no
published ports, unreachable from outside, exactly like a real private
backend fleet.

## 2. Anatomy of a load balancer

Every balancer — nginx, HAProxy, Envoy, a cloud ELB — is the same small
set of parts. Learn the parts and any product's config becomes readable:

| Component                      | Job                                   | In this lab                                    |
| ------------------------------ | ------------------------------------- | ---------------------------------------------- |
| **Listener**                   | the door: address + port to accept on | `listen 80` (published as `localhost:8080`)    |
| **Pool** (upstream group)      | the set of backends to serve from     | `upstream biryani { server api1:3000; … }`     |
| **Scheduler**                  | which pool member gets each request   | `least_conn`, `weight=3`, `hash $cookie_sid …` |
| **Health checker**             | who is (still) fit to receive traffic | passive: `max_fails` / `fail_timeout`          |
| **Session persistence** (opt.) | remember which client goes where      | `hash $cookie_sid consistent` (step 05)        |

The life of one request through those parts:

```text
listen :80  →  health-checked pool biryani  →  scheduler picks a member
            →  proxy_pass opens the upstream connection  →  response relayed
```

The parts diverge by product, not by concept: open-source nginx ships a
passive health checker only; nginx Plus, HAProxy and cloud balancers add
active probing (§6). Envoy adds a stats/sidecar model on top of the same
five parts.

Two pieces of vocabulary that appear everywhere in balancer docs:

- **frontend vs backend** (nginx: client side vs upstream side) — and
  **north–south** (client → edge) vs **east–west** (service → service)
  traffic, which decides _where_ balancers and meshes sit.
- **member state**: a pool member is _up_, _benched_ (temporarily
  skipped by the health checker), or _down/administrative_ (`server …
down;` — the maintenance switch).

## 3. L4 vs L7 — where the balancing decision happens

### How L4 balances

An **L4** balancer works on the connection: it sees IPs, ports, the TCP
handshake — and nothing inside. Classic implementations forward by
rewriting addresses (DNAT): the packet's destination becomes the chosen
backend, which replies through the balancer. Per-connection decision,
no parsing, near-line-rate cheapness. Examples: IPVS/`ipvsadm`, cloud
NLBs, `stream {}` in nginx.

### How L7 balances

An **L7** balancer **terminates** the client's connection and speaks the
protocol itself: it reads the full HTTP request — method, path, cookies,
headers — decides per _request_, then opens (or reuses) its own
connection to a backend and relays the answer. nginx's `proxy_pass` in
this lab is an L7 **reverse proxy**.

The termination step is why L7 can do everything L4 can't:

| Capability                           | L4           | L7                                                     |
| ------------------------------------ | ------------ | ------------------------------------------------------ |
| sees the request (path, cookies)     | ✗            | ✓ — routes by content                                  |
| sticky sessions by cookie            | ✗            | ✓ — step 05                                            |
| rate limits per client/path          | ✗            | ✓ — step 07                                            |
| retries a request on another backend | ✗            | ✓ — step 06 (a new request, not just a new connection) |
| rewrites / adds headers              | ✗            | ✓ — `X-Upstream`, `X-Forwarded-For`                    |
| TLS termination & inspection         | pass-through | ✓ — decrypt once, at the edge                          |
| per-connection cost                  | tiny         | parse + two connections per request                    |

The costs are symmetric: L7 pays CPU (parsing, two connections instead
of one) and must understand the protocol; L4 is blind but nearly free.
Rule of thumb: **need to read the request? L7. Pure throughput? L4.**
Real stacks often chain them — an L4 balancer spreading load across
several L7 proxies. This lab lives entirely at L7; its step-05 cookie
routing and step-07 rate limiting are impossible at L4.

## 4. The algorithms

One line in the `upstream` block swaps the strategy — that's the lab's
central trick. There is no best one; each buys a different fairness.

### Round robin (the default)

Hand out requests in rotation: api1 → api2 → api3 → api1. **Assumes two
equalities**: members have equal capacity, and requests have equal cost.
Both are approximations — the second one is the interesting lie (step 04
exists to expose it: equal _counts_ on a slow member means unequal
_latency_).

### Weighted round robin

`weight=N` (default 1) gives a member N shares of every W total requests.
Nginx doesn't naively batch (aaabc aaabc) — it runs **smooth WRR**,
spreading the strong member's share through the sequence. Watch the
`current_weight` bookkeeping with weights 5, 1, 1 (total 7):

| Round | a   | b   | c   | pick  | after subtracting 7 from the pick |
| ----- | --- | --- | --- | ----- | --------------------------------- |
| 1     | 5   | 1   | 1   | **a** | a=−2                              |
| 2     | 3   | 2   | 2   | **a** | a=−4                              |
| 3     | 1   | 3   | 3   | **b** | b=−4                              |
| 4     | 6   | −3  | 4   | **a** | a=−1                              |
| 5     | 4   | −2  | 5   | **c** | c=−2                              |
| 6     | 9   | −1  | −1  | **a** | a=2                               |
| 7     | 7   | 0   | 0   | **a** | all zero — cycle restarts         |

Seven rounds → five a's, one b, one c — interleaved, not bunched.
Step 03's `weight=3` → 6/2/2 per ten requests is the same mechanism.

### least_conn

Send each new request to the member with the fewest **in-flight**
requests. Bookkeeping cost: a counter per member, updated per request.
Ties break by round robin. It routes by _load_ instead of _count_, so a
slow or capacity-poor member drains naturally — step 04: 10/10/10 and
~6.1 s (round robin) vs 2/13/15 and ~2.1 s. Caveat with long-lived
connections (WebSockets, HTTP/2 push — see [NETWORKING.md](NETWORKING.md)):
"in-flight" stops meaning "busy", and the counts skew.

### hash — and why `consistent` matters

`hash $cookie_sid consistent;` maps a key to a member via hashing: same
key → same member, every time. Plain modulo hashing (`hash % N`) has a
brutal failure mode: change N and nearly **every** key remaps —

```text
3 members → 4 members:  hash % 3 → hash % 4   ≈ 3/4 of keys change server
```

Every user loses their session, every cache misses. **Consistent
hashing** (ketama, the `consistent` keyword) instead places members and
keys as points on a ring; a key belongs to the next member clockwise.
Add a member and only the keys in that new slice move:

```text
before:  k1→api1  k2→api2  k3→api3  k4→api1
api4 joins (takes ~1/4 of the ring):
after:   k1→api1  k2→api4  k3→api3  k4→api1     ≈ 1/4 of keys moved
```

That stability is the entire point — the `api4` challenge measures it
live. Costs: few keys → uneven spread (three of four lab users share
api1); empty key (no cookie) → round-robin fallback; and the key choice
is policy: cookie sid, user ID, request path (cache affinity)…

### ip_hash

`ip_hash` = `hash $client_ip` in disguise. In the lab every request comes
from one machine → one member gets everything. In production the same
happens at corporate scale: one office NAT, one mobile carrier —
thousands of _people_, one _IP_. Prefer a key you control (cookie, user
ID); treat ip_hash as a fallback for stateful legacy apps.

### Choosing

| Algorithm           | Buys                             | Costs                                    |
| ------------------- | -------------------------------- | ---------------------------------------- |
| round robin         | simplicity, per-request fairness | ignores capacity and request cost        |
| + `weight`          | heterogeneous fleets             | you must know the capacities             |
| `least_conn`        | latency-aware spreading          | blind with long-lived connections        |
| `hash … consistent` | stickiness, stable remapping     | uneven spread, needs a good key          |
| `ip_hash`           | stickiness without cookies       | NAT collapses many users onto one member |

Default advice: start with round robin + `zone`; add `least_conn` when
members differ in speed or requests differ in cost; add consistent hash
only when something genuinely needs stickiness.

## 5. Workers and shared state

### The nginx process model

One **master** process reads the config, open the listening sockets, and
supervise a set of **workers** — `worker_processes auto` = one per CPU
core. Each worker is an event loop (epoll/kqueue) that handles thousands
of connections at once. The kernel spreads incoming connections across
workers — which is the root of step 01's surprise.

### Per-worker vs shared state

Anything a worker computes into its own memory is invisible to the other
workers. Round-robin position (step 01), rate-limit token counts (step 07) — per-worker, each worker starts fresh. `zone <name> <size>` moves
the state into a **shared memory segment** all workers read and write
atomically: `zone biryani 64k` shares the upstream's scheduler state
(rotation, weights, failure counts); `zone=per_ip:10m` shares the
rate-limit buckets — a 10 MB zone tracking on the order of 10⁵ IPv4
client keys. Sizes are cheap at this scale; running out shows up as
evictions, not errors.

The lesson generalizes far past nginx: **state computed in one process's
memory becomes wrong the moment a second process exists.** The same
sentence, one level up, is why _distributed_ rate limiting needs a shared
store ([NETWORKING.md](NETWORKING.md) §4) — and why your app's in-memory
cache disagrees with itself behind a load balancer.

## 6. Health checks: passive vs active

### Passive — judge by real traffic (open-source nginx)

No probing. Every real request is a probe:

1. A request to member X fails by the `proxy_next_upstream` criteria
   (connect error, timeout…) → the failure is **counted** against X.
2. Each failure also lowers X's **effective_weight** — a soft signal, so
   X _gradually_ receives less traffic before any hard rule fires.
3. `max_fails` failures within `fail_timeout` → X is **benched** for
   `fail_timeout` (defaults: 1 failure / 10 s; step 06 sets
   `max_fails=2 fail_timeout=15s` for api1).
4. After the window, real traffic probes X again; successes restore its
   effective weight step by step.

Cost: zero extra traffic and instant reaction — but the **first request
that finds the failure pays the timeout**, and quiet members are never
tested at all (the push-connection trap).

### Active — probe on a schedule (Plus, HAProxy, Envoy, cloud LBs)

The balancer polls a health endpoint on each member on a timer
(`GET /health` — which this lab's backends answer). Two different
questions hide in "is it healthy":

- **liveness** — the process exists (`/health` 200)
- **readiness** — it can actually serve (dependencies up, warm caches)

A member can be live but not ready (just booted, DB reconnecting) —
routable answers to "should it get traffic _now_?". Frequency is a
trade-off: probe often (seconds) for fast detection and flapping risk,
or rarely for calm and slow detection; production configs de-bounce
(2–3 consecutive failures before benching).

Detection speed is your availability's **MTTR** — see the availability
math in [SYSTEM-DESIGN.md](SYSTEM-DESIGN.md) §4: cutting minutes of
detection out of recovery is often worth more than failing less often.

## 7. Statelessness, sessions, and where state goes

### Stateless

A **stateless** service keeps nothing between requests: any request can
go to any member, and any member can vanish without a customer noticing.
That property is what makes the rest of the lab cheap — failover works
(step 06) because there's nothing on api2 to lose; scale-out works (the
`api4` challenge) because no member is special; rolling deploys work
because members are interchangeable.

Sessions are the classic enemy. Where the state can live instead:

| Strategy                     | How it works                        | Costs                                                      |
| ---------------------------- | ----------------------------------- | ---------------------------------------------------------- |
| **Sticky routing** (step 05) | hash maps the client to one member  | uneven spread; restarts hurt; adds routing state to the LB |
| **Client-side state**        | cookies / signed tokens hold it     | size and trust limits; not secret material                 |
| **Centralized store**        | Redis/DB holds it, any member reads | another system to run, one more hop                        |
| **Replicated sessions**      | every member holds a copy           | sync cost; complexity; mostly legacy                       |

Modern default: **stateless app + centralized store**; sticky routing is
the shortcut when the store doesn't exist yet, and consistent-hash is
the _least bad_ sticky (stable under membership change, §4).

The lab's `api/server.js` is honest about its one piece of state: the
`handled` counter — local, per-instance, reset on every recreate. A tiny
live reminder that per-instance state is exactly what scaling erases.

## 8. Failover, retries, and idempotency

### The retry flow

When a chosen member fails a request, `proxy_next_upstream` decides
whether to retry it elsewhere. Its vocabulary:

```nginx
proxy_next_upstream error timeout;   # the lab: connect errors + read timeouts
# others: invalid_header, http_500, http_502, http_503, http_504, http_429 …
# and:   non_idempotent   # ← also retry POST/… — see below before using
```

Guard rails that stop a cascade: `proxy_next_upstream_tries` (attempt
count cap) and `proxy_next_upstream_timeout` (total wall-clock cap) —
both default-bounded. Without them, a fully broken pool turns one
request into three attempts × three members of waiting.

### Why POST is not retried: idempotency

**Idempotent** = repeating the operation converges to the same result.
Retrying an idempotent request is always safe; retrying a non-idempotent
one may double its effect:

| Method   | Safe (no side effects) | Idempotent (repeatable)      | Retriable safely?           |
| -------- | ---------------------- | ---------------------------- | --------------------------- |
| GET/HEAD | ✓                      | ✓                            | ✓                           |
| PUT      | ✗                      | ✓ (same write)               | ✓                           |
| DELETE   | ✗                      | ✓ (second delete is a no-op) | ✓                           |
| POST     | ✗                      | ✗ (two orders!)              | ✗ — nginx won't, by default |
| PATCH    | ✗                      | depends                      | ✗ in general                |

Step 06's sharpest demo: a hung api1 makes a GET take 3 s and then
succeed **via the retry** — but a POST that lands there gets **504**.
nginx refuses to repeat it: api1 may have written the order and merely
failed to answer; a blind retry could place it twice. That default is a
feature. Override (`non_idempotent`) only when _you_ have made the
endpoint idempotent server-side (idempotency keys, dedup).

(Safety ≠ idempotency: GET is both; PUT/DELETE are idempotent but not
safe; POST is neither.)

### Draining — planned failover

The same machinery serves maintenance: mark the member `down;` (or remove
it) and `nginx -s reload` — in-flight requests finish, new ones go
elsewhere. Zero-customer-impact deploys are "failover on purpose":
drain, replace, undrain. [PRODUCTION.md](PRODUCTION.md)'s auto-scaling
story is this loop automated.

## 9. Rate limiting (the short version)

The lab's step 07 is a token bucket: `rate=5r/s` drips tokens,
`burst=10 nodelay` lends up to ten instantly, beyond → `429` (not
nginx's default 503 — the honest code). Bucket state lives in the shared
`zone=per_ip:10m`, keyed by client IP.

The full treatment — algorithms (leaky, fixed/sliding window), keying
(IP vs API key vs tenant), distributed limiting, `Retry-After` and
polite 429s — is [NETWORKING.md](NETWORKING.md) §4.

## 10. Common misconceptions

| Misconception                                      | Reality                                                                               |
| -------------------------------------------------- | ------------------------------------------------------------------------------------- |
| "Round robin always goes api1→api2→api3 in order." | Only with a shared `zone`; per-worker counters scramble it (step 01→02).              |
| "If a server dies, customers see errors."          | nginx retries on the next backend — six out of six 200s (step 06).                    |
| "On timeout, nginx retries everything."            | Only safe (idempotent) requests — POST gets a 504, deliberately.                      |
| "Saving the config file applies it."               | `nginx -t` then `nginx -s reload` — the running config is otherwise untouched.        |
| "The backend sees the customer's IP."              | It sees the load balancer's IP; the truth travels in `X-Forwarded-For` (step 08).     |
| "hash/ip_hash spreads clients evenly."             | Hashing maps keys to servers; balance is statistical, not guaranteed.                 |
| "L7 is just a faster L4."                          | Different layer, different powers: content routing, retries, rate limits.             |
| "A balancer makes the system available."           | It makes the _pool_ redundant — the balancer itself becomes the SPOF (PRODUCTION.md). |
