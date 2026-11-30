# System-design fundamentals — through this lab

The five ideas every system-design conversation starts with, each grounded in
something the load-balancing lab actually does. The lab walkthrough is
[LAB.md](LAB.md); the networking side is [NETWORKING.md](NETWORKING.md).

## Functional vs non-functional requirements

**Functional** requirements say what the system _does_: "the customer can
order a pizza", "the API returns a quote". **Non-functional** (NFRs) say how
_well_ it must do it: how fast, how available, how many at once, how
consistently.

Load balancing is an NFR subject — no feature asks for it, but "survives one
dead server" and "stays under 500 ms at peak" do. The lab makes several NFRs
_executable configuration_:

| NFR                           | Where the lab enforces it                             |
| ----------------------------- | ----------------------------------------------------- |
| latency budget                | `proxy_read_timeout 3s` — step 06 (give up, retry)    |
| fairness / abuse control      | `limit_req … rate=5r/s` — step 07 (429 beyond budget) |
| availability under failure    | `proxy_next_upstream` — step 06 (no customer impact)  |
| capacity of the backend fleet | `weight`, `least_conn` — steps 03–04                  |

The same idea in one line: thresholds and timeouts are requirements you can
`nginx -t`.

## Back-of-envelope estimation

Rough arithmetic before any detailed design: does this even fit on one
machine? The classic inputs and how to get them:

- **DAU** (daily active users) → **QPS**: `DAU × requests-per-user ÷ 86 400`,
  then multiply by a peak factor of ~2–3 (traffic isn't flat).
- **Storage**: `requests/day × bytes-per-write × retention`.
- **Bandwidth**: `QPS × response size` (both directions, headers included).

A worked example, at pizza-shop scale:

```text
100 000 DAU × 20 requests each ÷ 86 400 s      ≈ 23 r/s average
× 3 peak factor                                ≈ 70 r/s peak
× 2 KB average response                        ≈ 140 KB/s — trivial bandwidth
```

One small nginx instance forwards thousands of requests per second — so at
this scale the load balancer is _not_ about raw capacity. It buys the other
two NFRs: failover (step 06) and zero-downtime capacity changes. Estimation
tells you when the balancing problem becomes a _capacity_ problem (spoiler:
much later than it feels).

## Latency vs throughput

- **Latency** — how long _one_ request takes. Never an average alone: report
  percentiles (p50, p95, p99), because the tail is what users remember.
- **Throughput** — how many requests per second the _system_ finishes in
  total.

They are not the same, and they fight: as utilization approaches 100%,
queueing sends latency up long before throughput stops rising. (Little's
law, `L = λ × W`: queue length = arrival rate × wait time.)

Step 04 of this lab is the whole idea in two runs, with the same 30 requests
and one 2-second backend:

| Config       | Throughput          | What the user feels                 |
| ------------ | ------------------- | ----------------------------------- |
| round robin  | 30 requests / 6.1 s | every third request waits ~2s+      |
| `least_conn` | 30 requests / 2.1 s | the slow server gets almost no work |

Same fairness _per request count_ (10/10/10), same backends — different
latency. Distribution strategy _is_ a latency feature.

## Availability, SLA, SLO — "the nines"

Availability = uptime ÷ total time, and the shorthand is brutal:

| Availability | Downtime per year |
| ------------ | ----------------- |
| 99%          | 3.65 days         |
| 99.9%        | 8.77 hours        |
| 99.99%       | 52.6 minutes      |
| 99.999%      | 5.26 minutes      |

- **SLA** — the promise in the contract (with consequences when broken)
- **SLO** — the internal target you actually engineer for
- **Error budget** — the downtime your SLO _allows_; you spend it on
  releases and risk

Redundancy in _series_ multiplies unavailability: if each backend is up
99%, three of them are down simultaneously `(1%)³` — but only if something
reroutes traffic around a failure. That's step 06: a dead backend makes the
_fleet's_ availability near-perfect _because_ nginx retries. The catch is
the balancer itself: it's now the single point of failure, which is why
[PRODUCTION.md](PRODUCTION.md) starts with running two of them.

## Scalability: vertical vs horizontal

- **Vertical** ("scale up") — a bigger machine. Simple, no code changes,
  but there's a ceiling, a price cliff, and an upgrade usually means
  downtime.
- **Horizontal** ("scale out") — more machines. No single-machine ceiling,
  failure kills one slice instead of the whole system, and capacity arrives
  in cheap increments — but it _requires_ the ideas in this repo: a load
  balancer to spread traffic, stateless backends, health checks, and
  consistent hashing so reshuffling moves few users.

The lab is horizontal scaling in miniature: three small containers, one
door. The step-03 `weight=3` is a heterogeneous fleet (a bigger instance
takes more traffic), and the `api4` challenge is a scale-out event —
[PRODUCTION.md](PRODUCTION.md)'s DNS/auto-scaling notes are what it grows
into.

One test for "is my service ready to scale horizontally?": **stop one
instance** (`make stop s=api2`). If customers notice, state or sessions are
in the way — see [BASICS.md](BASICS.md) on stateless services.
