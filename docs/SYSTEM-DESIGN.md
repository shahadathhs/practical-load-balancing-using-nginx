# System-design fundamentals — a reference, through this lab

The five ideas underneath every system-design conversation, each treated as
a reference: definitions, the math, worked examples, rules of thumb — and
where this lab makes each one concrete. Companion pages:
[NETWORKING.md](NETWORKING.md) (transport and API edge),
[BASICS.md](BASICS.md) (load-balancing mechanics), [LAB.md](LAB.md) (the
walkthrough).

## 1. Functional vs non-functional requirements

### Functional: what the system does

Functional requirements describe behavior — the features. "A customer can
order a pizza", "the API returns a quote", "a user can log in and see their
order history." They answer _what_, and they're usually testable as
true/false: the feature exists or it doesn't.

### Non-functional: how well it does it

NFRs are cross-cutting qualities that every feature inherits. The classic
families, with the question each one asks:

| Family          | The question it answers              | Typical expression                |
| --------------- | ------------------------------------ | --------------------------------- |
| Performance     | how fast, under how much load?       | p95 < 300 ms at 500 r/s           |
| Scalability     | how does it behave at 10× the load?  | linear cost, flat latency         |
| Availability    | how often is it usable?              | 99.95% (52 min/yr downtime)       |
| Reliability     | how does it behave when things fail? | no data loss, auto-recovery       |
| Consistency     | how stale/divergent may answers be?  | read-after-write within 100 ms    |
| Security        | who can do what?                     | authn, authz, encryption at rest  |
| Maintainability | how costly is change?                | deploy in < 15 min, rollback in 2 |
| Observability   | can you explain production behavior? | traces, metrics, logs queryable   |

### The rule: an NFR without a number is a wish

The difference between a usable requirement and a poster:

```text
bad:  "the system should be fast"
good: "p95 API latency < 300 ms at 500 r/s sustained, p99 < 1 s"
bad:  "the system should be highly available"
good: "99.9% availability measured monthly, excluding announced windows"
```

Unquantified NFRs can't be tested, can't gate a release, and can't be
traded off against each other — which is the next point.

### NFRs choose the architecture

Patterns exist to buy specific qualities. Read your NFRs and the shopping
list writes itself:

| If the requirement says…               | the architecture answers with…               |
| -------------------------------------- | -------------------------------------------- |
| survive any one machine dying          | redundancy → load balancer + health checks   |
| scale to 10× traffic without redesign  | stateless services, horizontal scaling       |
| p99 even under a slow dependency       | timeouts, retries, bulkheads, least_conn     |
| no customer sees overload collapse     | rate limiting / load shedding at the edge    |
| sessions without sticky infrastructure | token/session state in a shared store        |
| explain every incident                 | structured logs, metrics, distributed traces |

### This lab's NFRs, made executable

Load balancing is pure NFR work — no feature asks for it. The lab turns
four qualities into config that `nginx -t` validates:

| NFR                        | Lab enforcement                                            |
| -------------------------- | ---------------------------------------------------------- |
| latency budget             | `proxy_read_timeout 3s` — step 06: give up, retry, move on |
| abuse control / fairness   | `limit_req zone=per_ip rate=5r/s burst=10` — step 07       |
| availability under failure | `proxy_next_upstream error timeout` — step 06              |
| fleet capacity fit         | `weight=3`, `least_conn` — steps 03–04                     |

### NFRs fight each other

You cannot maximize all of them. Strong consistency costs latency;
availability and partition-tolerance trade off (CAP); caching hurts
freshness; aggressive rate limits hurt some legitimate users. The job is
not "all the qualities" — it's knowing **which ones your product actually
promises**, quantifying them, and consciously spending the rest. A pizza
shop does not need 99.999% — it needs orders to keep flowing.

## 2. Back-of-envelope estimation

### Why estimate

Three moments call for it: **before designing** (does one machine suffice,
or is this a fleet?), **in reviews and interviews** (sanity-check a
proposal in two minutes), and **in capacity planning** (when do we hit the
wall?). The goal is order-of-magnitude confidence, not precision.

### The vocabulary

| Term             | Meaning                                             |
| ---------------- | --------------------------------------------------- |
| DAU / MAU        | daily / monthly active users                        |
| QPS / RPS        | requests per second (read QPS and write QPS differ) |
| peak factor      | peak ÷ average load — usually 2–3× (events: 10×+)   |
| read/write ratio | reads per write; drives caching and replication     |
| payload          | bytes per request/response, headers included        |
| fan-out          | one user action → N backend requests                |
| working set      | the hot data that must be served fast               |

### Powers of two (the decimal shorthand)

Estimates speak in powers of two so magnitudes are obvious:

| Power | Roughly     | Power | Roughly            |
| ----- | ----------- | ----- | ------------------ |
| 2^10  | 1 thousand  | 2^30  | 1 billion (1 GiB)  |
| 2^16  | 65 thousand | 2^32  | 4 billion          |
| 2^20  | 1 million   | 2^40  | 1 trillion (1 TiB) |
| 2^24  | 16 million  | 2^50  | 1 quadrillion      |

(Storage vendors use decimal — 1 TB = 10^12 B — while software uses binary
— 1 TiB = 2^40. A "1 TB" disk shows as ~931 GiB. Expect the gap.)

### Latency numbers worth memorizing

Order-of-magnitude, not gospel (from Dean & Barroso' classic list, rounded):

| Operation                      | Order of magnitude      |
| ------------------------------ | ----------------------- |
| L1 cache reference             | ~1 ns                   |
| Mutex lock/unlock              | ~25 ns                  |
| Main memory reference          | ~100 ns                 |
| Read 1 MB sequentially, memory | ~250 µs                 |
| Same-DC network round trip     | ~0.5 ms                 |
| SSD random read                | ~150 µs                 |
| Read 1 MB sequentially, SSD    | ~1 ms (fast NVMe: less) |
| Disk seek                      | ~10 ms                  |
| Cross-continent round trip     | ~100–150 ms             |

The takeaway: **memory is ~1000× faster than disk; a DC round trip is
~10,000× an L1 hit**. Also, all of these are dwarfed by humans: a blink is
100 ms.

### Traffic: DAU → QPS

```text
QPS_avg = DAU × requests-per-user-day ÷ 86 400
QPS_peak = QPS_avg × peak factor (2–3×)
```

Worked example, a pizza shop:

```text
100 000 DAU × 20 requests each ÷ 86 400 s  ≈ 23 r/s average
× 3 peak factor                            ≈ 70 r/s peak
```

A read-heavy social feed with fan-out:

```text
1M DAU × 60 actions × 5 requests per action ÷ 86 400 ≈ 3 500 r/s avg
× 2.5 peak                                          ≈ 8 700 r/s peak
read:write 19:1 → ~8 300 r/s reads, ~440 r/s writes
```

### Storage

```text
bytes/day = writes/day × bytes-per-record × replication factor
storage   = bytes/day × retention × (1 + growth headroom)
```

Worked example — a chat app:

```text
2M users × 40 messages/day × 200 B  = 16 GB/day
× 3 replicas                        = 48 GB/day
× 1 year retention                  ≈ 17.5 TB (+ indexes ≈ 2×)
```

### Bandwidth

```text
egress = QPS_peak × avg response size × 8 (bits)
```

The pizza shop at 70 r/s × 2 KB ≈ 1.1 Mbit/s — one network card laughs at
it. The feed at 8 700 r/s × 50 KB ≈ 3.5 Gbit/s — now you're sizing NICs,
LB throughput, and thinking about CDNs for static content.

### This lab, at its own scale

Measured honestly: the lab's 30-parallel-request burst is ~30 r/s for one
second. A single small nginx instance forwards **thousands of r/s** — so
at pizza-shop scale the load balancer is not a capacity device. It buys
**failover** (step 06) and **rolling change** (swap a backend without
downtime). Estimation tells you when balancing becomes a _capacity_
problem: only when QPS_peak outgrows one balancer, or one backend, with
headroom to spare.

### Margins

Multiply every estimate by **2–3× for safety**, and re-estimate when usage
doubles — the assumptions (payloads, read ratio, peak shape) drift. An
estimate is a living document, not a one-time ritual.

## 3. Latency vs throughput

### Two different questions

- **Latency** — how long _one_ request takes (ms). A property of a single
  request; always a _distribution_, never just an average.
- **Throughput** — how many requests per second the _system_ completes
  (r/s). A property of the whole system; a single number (per
  configuration).

A system can have terrible latency and great throughput (deep queues),
or great latency and terrible throughput (one fast lane). Optimization
targets differ, so always name which one you mean.

### Averages lie — use percentiles

If 99 requests take 10 ms and one takes 2 s: the average (~30 ms) tells a
happy story; p50 = 10 ms; **p99 = 2 s**. Users don't experience averages —
they experience their own request. Report p50/p95/p99, and watch the tail:

| Percentile | What it captures                       |
| ---------- | -------------------------------------- |
| p50        | the typical experience                 |
| p95        | the 1-in-20 bad experience             |
| p99        | the tail — SLAs usually live here      |
| p99.9      | affected by GC pauses, lock contention |

**Tail amplification**: a page-load that fans out to 20 backend calls
fails its own latency target if _any one_ call is slow. Even with each
call at p99 = 1% bad, `1 − 0.99^20 ≈ 18%` of page loads hit a slow call.
Fan-out multiplies tail probability.

### Little's law — the queue inside your system

```text
L = λ × W        (in-flight requests = arrival rate × latency)
```

At 200 r/s and 150 ms average latency, there are ~30 requests in flight
right now. Two uses: size connection pools and thread counts from real
numbers (not vibes), and reason backwards — if `L` keeps growing, either
λ rose (more load) or W did (a dependency slowed). It also explains the
lab's step 04: with 4 parallel curls and a 2 s backend, L is capped at 4 —
the others can't start, so _their_ latency inflates even though they're
fast.

### Why latency explodes near full utilization

Queueing (M/M/1 intuition): requests arrive randomly; service has one
rate μ. As arrival rate λ approaches μ, waits don't grow linearly — they
blow up:

| Utilization (λ/μ) | Approx. wait multiplier |
| ----------------- | ----------------------- |
| 50%               | ~2× service time        |
| 70%               | ~3.3×                   |
| 80%               | ~5×                     |
| 90%               | ~10×                    |
| 95%               | ~20×                    |

This is the classic **"run at 70%" rule**: past ~70–80% utilization, added
load converts almost entirely into latency, not throughput. When a system
"goes slow at peak but the CPUs aren't maxed", look for a queue
downstream running hot — pools, locks, a single slow backend (step 04's
api1).

### Latency budgets

Split an end-to-end target across hops, and each owner gets a number:

| Hop                      | Budget (example, 300 ms total) |
| ------------------------ | ------------------------------ |
| client → LB network      | 30 ms                          |
| nginx forwarding         | 5 ms                           |
| LB → backend network     | 20 ms                          |
| backend logic            | 100 ms                         |
| backend → cache/db       | 125 ms                         |
| serialization + response | 20 ms                          |

Budgets make degradation **local and visible**: the step that blows its
budget is the step to fix. The lab's `proxy_read_timeout 3s` is a hard
budget: past it, nginx stops waiting and retries — turning a hung backend
into a 3-second worst case instead of an infinite one.

### The lab, measured

Step 04 is the whole section as one experiment (same 30 requests, 4
parallel, one 2 s backend):

| Scheduler    | Throughput     | Latency story                    |
| ------------ | -------------- | -------------------------------- |
| round robin  | 30 req / 6.1 s | every third request queues ~2 s+ |
| `least_conn` | 30 req / 2.1 s | slow backend starves, others fly |

To measure a single request's phases, curl can time them:

```sh
curl -s -o /dev/null -w "dns %{time_namelookup}s  connect %{time_connect}s  \
ttfb %{time_starttransfer}s  total %{time_total}s\n" localhost:8080
```

`time_connect` = TCP done; `time_starttransfer` − `time_connect` ≈ server
processing; the gaps between phases name the guilty layer.

## 4. Availability, SLAs, SLOs, and the nines

### SLI → SLO → SLA — the hierarchy

- **SLI** (indicator) — the measurement: "fraction of requests that
  answered non-5xx in < 500 ms".
- **SLO** (objective) — the target you engineer for internally: "SLI ≥
  99.9% over 30 days".
- **SLA** (agreement) — the contractual promise, with consequences
  (credits, penalties) if broken. Always looser than your SLO — you
  promise customers less than you expect of yourself.

### The nines

| Availability | Downtime / year | / month   | / week    |
| ------------ | --------------- | --------- | --------- |
| 99%          | 3.65 days       | 7.3 hours | 1.7 hours |
| 99.9%        | 8.8 hours       | 43.8 min  | 10.1 min  |
| 99.99%       | 52.6 min        | 4.4 min   | 1.0 min   |
| 99.999%      | 5.3 min         | 26 s      | 6 s       |

Two honest observations: each extra nine costs ~10× engineering effort;
and "the nines" ignore _degradation_ — a system answering every request
in 20 s is "available" by this metric and useless by any other. Pair
availability SLOs with latency SLOs.

### Composite availability: series and parallel

Components in **series** (all must work — a request through LB → backend):

```text
A_total = A₁ × A₂ × …
99.9% (LB) × 99.9% (backend) = 99.8%   ← worse than either part
```

Components in **parallel** (any one suffices — a fleet behind failover):

```text
A_total = 1 − (1−A₁)(1−A₂)…
two 99% backends with working failover: 1 − (0.01)² = 99.99%
```

Note the trap: the parallel formula's magic assumes **failover works**.
Without it, a dead backend's traffic fails — which is the whole point of
step 06 (`proxy_next_upstream`) and of health checks. And observe: with
failover in place, the **load balancer itself is now the series
component** — the single point of failure. That's why
[PRODUCTION.md](PRODUCTION.md) begins with running two balancers.

### MTBF and MTTR

```text
availability = MTBF / (MTBF + MTTR)
```

Mean time _between_ failures ÷ (that + mean time _to_ recover). Two ways
to improve: fail less often (MTBF — engineering quality) or **recover
faster** (MTTR — detection + automated response). MTTR is usually the
cheaper lever, and detection time dominates it: passive health checks
discover a dead backend on the first real request (milliseconds); active
polling notices it without any customer traffic. Unmonitored systems have
MTTR measured in "whenever someone complains".

### Error budgets

An SLO of 99.9% per month buys 43.8 minutes of "allowed" breakage — the
**error budget**. Spend it deliberately: releases, experiments, planned
risk. When the budget is spent, freeze features and pay down reliability.
This turns "reliability vs velocity" from a shouting match into
accounting.

## 5. Scalability: vertical vs horizontal

### The trade

|                       | Vertical (scale up)                             | Horizontal (scale out)                      |
| --------------------- | ----------------------------------------------- | ------------------------------------------- |
| What changes          | same box, bigger                                | more boxes                                  |
| Application changes   | usually none                                    | statelessness, balancing, deploy automation |
| Ceiling               | one machine's max                               | effectively none                            |
| Cost curve            | superlinear (top specs cost disproportionately) | near-linear                                 |
| Failure blast radius  | everything at once                              | one slice of capacity                       |
| Maintenance / upgrade | usually downtime                                | rolling, one instance at a time             |
| Fits best             | stateful cores (databases)                      | stateless services                          |

Vertical is not "the beginner option" — a single bigger Postgres box is
often the _right_ answer well past the point where a fleet of small ones
feels more "scalable". Horizontal pays a complexity tax, and only wins
when the requirements say: no single machine suffices, or no single
machine may be a single point of failure.

### The scaling cube

Three independent directions to scale a system:

- **X-axis — clone**: identical copies of the whole app behind a load
  balancer. Cheapest; exactly what this lab models.
- **Y-axis — split by function**: different service types (orders,
  payments, search) behind different balancers/pools. Microservices.
- **Z-axis — shard by data**: identical code, each instance owning a
  slice of users or records; a router decides the slice. Needed when one
  dataset outgrows any replica — and strikingly similar to step 05's
  `hash $cookie_sid` (a sharding function that happens to live in nginx).

Real systems move along all three axes over their life.

### Amdahl's law — the speedup limit

```text
S = 1 / ((1 − p) + p / n)        p = parallel fraction, n = parallelism
```

If 90% of the work scales with more machines but 10% is serial (a lock, a
single shared database), then with **infinite** machines:
`S → 1/0.1 = 10×` — never more. Find the serial fraction before buying
the 11th replica; it, not the fleet size, sets your ceiling.

### The horizontal checklist

An application is _ready_ to scale out when it passes this — all of which
this repo demonstrates:

- [ ] requests are independent — no in-memory session coupling (see
      [BASICS.md](BASICS.md) on stateless services)
- [ ] a balancer spreads traffic — and picks up dead instances
      (`upstream`, health checks)
- [ ] any instance can vanish safely — test it: `make stop s=api2`
- [ ] capacity can change without downtime — weight, or add `api4`
- [ ] deploys roll instance by instance — recreate, drain, next

### The lab as horizontal, in miniature

`docker compose up` gives you a four-instance fleet on one laptop: X-axis
cloning, private network, one door. Step 03's `weight=3` is a
_heterogeneous_ fleet (a stronger member takes more share); the `api4`
challenge is a scale-out event; [PRODUCTION.md](PRODUCTION.md) is what
the same moves look like when DNS and auto-scaling groups replace
`docker compose`.
