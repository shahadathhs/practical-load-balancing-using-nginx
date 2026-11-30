# Networking & API design — a reference, through this lab

The transport and protocol layer a load balancer lives on, and the
API-edge patterns that grow next to it. Reference depth: how each
technology actually works, what it costs, and what it does to a load
balancer. Companion pages: [BASICS.md](BASICS.md) (load-balancing
mechanics), [SYSTEM-DESIGN.md](SYSTEM-DESIGN.md) (capacity and
availability), [LAB.md](LAB.md) (the walkthrough).

## 1. TCP, UDP, and HTTP/1.1 → HTTP/3

### TCP: a contract about order and delivery

Before any data, TCP negotiates a connection — the **three-way handshake**:

```text
client                     server
  │ ─── SYN (my seq no.) ──▶ │      ─
  │ ◀── SYN-ACK ──────────── │      ─ 1 RTT before any payload
  │ ─── ACK ───────────────▶ │      ─
  │ ─── request bytes ─────▶ │
```

From then on TCP promises: **ordered** (sequence numbers), **reliable**
(acknowledgements; losses retransmit), **flow-controlled** (the receiver
paces the sender), and **congestion-controlled** (the network is paced
too — slow start ramps a new connection's rate up cautiously, which is
why fresh connections start slow). The price: a handshake before data,
retransmit waits after loss, and state on both ends.

### UDP: no promises, no overhead

UDP is one header on an IP datagram: ports, length, checksum — send and
forget. No handshake, no ordering, no retransmission. Wrong for an order
form; right when speed beats completeness and the _application_ handles
loss itself: DNS, live audio/video, game state, and — the big modern one —
as the substrate for **QUIC**.

Two side notes that matter to a balancer: **ports** are how one IP hosts
many services (the lab's backends all listen on `:3000` — different IPs,
same port); and **NAT** maps many private clients onto one public IP —
which is why `ip_hash`-style balancing can put an entire office or mobile
carrier on a single backend (see [BASICS.md](BASICS.md)).

### HTTP/1.1: one request per connection at a time

HTTP/1.1 is text over TCP: a request, a response. One at a time per
connection — a second request must wait for the first response to finish.
Browsers work around it by opening **~6 parallel connections per host**
(each paying the TCP handshake + slow start; some paid TLS on top).

So HTTP/1.1 traffic looks like: **many short-lived connections** — exactly
the shape of the lab's curl probes, and exactly why step 01's per-worker
round-robin state was visible at all. Workarounds of that era (domain
sharding, sprite images, concatenating JS/CSS) were all ways to dodge the
per-connection limit.

### HTTP/2: many requests, one connection

HTTP/2 replaces text with **binary frames**, and one TCP connection
carries many parallel **streams** (request/response pairs interleaved).
Headers are compressed (HPACK) — big for the era's multi-KB cookie
headers. One connection, no handshake-per-request, better slow-start
economics.

Its flaw is inherited from TCP: the streams share one ordered byte
stream, so **one lost packet stalls every stream** on the connection —
TCP head-of-line blocking. On a lossy mobile network, multiplexing
becomes a liability.

### HTTP/3: QUIC over UDP

QUIC rebuilds reliability, ordering, congestion control, **and TLS 1.3**
directly on UDP, per-stream:

| Property            | TCP + HTTP/2            | QUIC + HTTP/3                                            |
| ------------------- | ----------------------- | -------------------------------------------------------- |
| Transport           | TCP                     | UDP                                                      |
| HOL blocking        | per-connection          | per-stream (loss isolates)                               |
| Handshake           | TCP 1 RTT + TLS 1–2 RTT | combined, often **1 RTT; 0-RTT on resume**               |
| Connection identity | (IP, port) pair         | connection ID — **survives IP changes** (Wi-Fi → mobile) |

The 0-RTT/1-RTT handshake removes the "fresh connection starts slow"
tax; connection migration follows a phone across networks.

### What all of this means for a load balancer

1. **Request vs connection granularity.** HTTP/1.1 lets you balance by
   connection; HTTP/2+ makes connections long-lived with many requests
   inside them — an L7 balancer that _terminates_ HTTP (nginx here) still
   routes **per request**, opening and reusing its own upstream
   connections.
2. **Upstream connection reuse is a knob.** By default nginx opens a new
   upstream connection per request; with a pool it reuses them:

   ```nginx
   upstream biryani {
       zone biryani 64k;
       keepalive 32;              # warm upstream connection cache
       server api1:3000;
       # …
   }
   # in location /:
   #   proxy_http_version 1.1;
   #   proxy_set_header Connection "";   # strip hop-by-hop keep-alive header
   ```

   At high r/s this removes per-request handshakes to backends — a real
   throughput win, invisible at lab scale.

3. **Protocol choice changes traffic shape.** Long-lived HTTP/2+ and
   WebSocket connections skew `least_conn` counts, fill the `zone`
   differently, and change what "one connection" means in health-check
   logic. Step 01's surprise is a small instance of a general rule:
   _distribution depends on what a "unit of traffic" is._

## 2. Push: long polling, SSE, WebSockets

### The problem

Plain HTTP is pull-only: client asks, server answers, done. The server
cannot initiate — yet chat, live scores, and notifications all need
server-initiated delivery. Three standard answers, oldest first.

### Long polling — fake push with ordinary HTTP

Client sends a request; the server **holds it open** until data exists
(or a timeout), responds, and the client immediately re-asks. A message
loop with a permanent request in flight:

```text
client                    server
  │ ── GET /updates ───▶  │   (no data yet — server holds the request)
  │        … ~40 s …       │
  │ ◀─ 200 + payload ──── │   (data arrives → answer)
  │ ── GET /updates ───▶  │   (client re-asks instantly)
```

Works everywhere (it's just HTTP), costs a request in flight per client,
and bursts badly: a score change answers thousands of held requests at
once (the "thundering herd").

### SSE — a one-way stream over HTTP

Server-Sent Events: one long-lived response of `text/event-stream`, one
direction (server → client). The wire format is plain text frames:

```text
HTTP/1.1 200 OK
Content-Type: text/event-stream

event: order-status
id: 42
data: {"state":"baking"}

retry: 3000
```

The browser API reconnects automatically on connection loss and replays
the last `id` (`Last-Event-ID` header) so the server can resume the
stream. One-way only (client → server still needs normal requests), but
trivial to implement, proxy-friendly, and natural for feeds/progress.

### WebSocket — a bidirectional pipe

An HTTP request that asks to stop being HTTP:

```text
GET /chat HTTP/1.1
Upgrade: websocket
Connection: Upgrade
Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==
```

server answers `101 Switching Protocols` with a proof key, and the
connection is now a **framed bidirectional channel** (not HTTP anymore —
its own binary framing with text/binary frames, plus ping/pong
keepalives and close frames). Full duplex, low per-message overhead,
optional subprotocols (`Sec-WebSocket-Protocol: chat.v2`).

### Choosing

|                     | Long polling    | SSE                   | WebSocket                  |
| ------------------- | --------------- | --------------------- | -------------------------- |
| Direction           | server → client | server → client       | both                       |
| Transport           | plain HTTP      | plain HTTP stream     | own protocol               |
| Reconnect           | you build it    | built-in (+ resume)   | you build it               |
| Proxies / balancers | trivial         | fine (stream!)        | must allow Upgrade         |
| Cost per message    | a whole request | tiny frame            | tiny frame                 |
| Typical use         | legacy fallback | feeds, progress, logs | chat, games, collaboration |

Rules of thumb: need only server→client? SSE. Need both directions,
frequently and small? WebSocket. Must survive ancient middleware? Long
polling.

### What push does to a load balancer

- **Connections live for minutes or hours.** Round-robin "fairness" over
  connections is now fairness over _sessions_, not requests.
- **State pins to a backend.** The WebSocket's server-side state lives on
  one instance → connections must be sticky (step 05's `hash` — usually
  `hash $cookie_sid`, since IPs hide behind NAT), and deploys must
  **drain**: stop routing new sessions, let old ones age out.
- **Timeouts must grow.** Step 06's `proxy_read_timeout 3s` — perfect for
  request/response — kills every idle push connection. Real configs
  exempt push paths:

  ```nginx
  location /ws/ {
      proxy_pass http://push_pool;
      proxy_http_version 1.1;
      proxy_set_header Upgrade $http_upgrade;        # pass the handshake
      proxy_set_header Connection "upgrade";
      proxy_read_timeout 3600s;                      # idle WS survives
  }
  ```

- **Health checks go quiet.** "No traffic" on a push backend means
  nothing — thousands of users may be silently connected. Passive checks
  can't judge it; active ones must (see [BASICS.md](BASICS.md)).

## 3. API gateway, and API versioning

### What a gateway actually is

A **reverse proxy** forwards; a **load balancer** distributes; an **API
gateway** decides. It's the policy edge of an API — every request crosses
it and gets judged:

| Gateway concern       | What it does                                            |
| --------------------- | ------------------------------------------------------- |
| Authentication        | verify API keys / JWTs before anything else runs        |
| Authorization         | which key may call which route                          |
| Rate limiting / quota | per-key, per-plan, per-route limits (429 beyond)        |
| Routing               | `/v1/orders` → orders service; `/v1/search` → search    |
| Transformation        | rewrite paths/headers, aggregate microservice responses |
| Protocol translation  | HTTPS in → gRPC out; REST in → internal queue out       |
| Metering              | per-key usage records → billing                         |
| Edge observability    | one place where every request is visible                |

### Gateway vs LB vs proxy vs mesh — the four-way confusion, resolved

|               | Core question                                     | Layer    | Typical product              |
| ------------- | ------------------------------------------------- | -------- | ---------------------------- |
| Reverse proxy | "answer on behalf of whom?"                       | any      | nginx (its day job)          |
| Load balancer | "which member of the pool?"                       | L4 or L7 | nginx upstream, HAProxy, ELB |
| API gateway   | "is this request allowed, and where is this API?" | L7       | Kong, Tyk, AWS API GW        |
| Service mesh  | "how do my services talk to _each other_?"        | sidecars | Istio, Linkerd               |

North–south traffic (clients → your edge) meets gateways and balancers;
east–west (service → service inside) is mesh territory. They stack rather
than compete — and this repo's nginx already wears two hats:
`proxy_pass http://biryani` is pure balancer, while step 07's per-client
rate limit and step 06's retry policy are gateway behaviors. Generalize
that pattern and you've built a gateway.

### Versioning — the gateway's most API-shaped job

Requirements change; clients can't all upgrade at once. Four strategies:

| Strategy       | Example                                    | Pros               | Cons                       |
| -------------- | ------------------------------------------ | ------------------ | -------------------------- |
| URI path       | `/v1/orders`                               | obvious, cacheable | routing churn, "v7" shame  |
| Request header | `Accept: application/vnd.x+json;version=2` | keeps URIs clean   | invisible in logs/links    |
| Custom header  | `X-API-Version: 2`                         | simple             | non-standard, same opacity |
| Query param    | `/orders?version=2`                        | trivial            | cache-busting, ugly        |

URI path wins in practice because it makes versions **visible and
routable** — which is exactly what a balancer/gateway is good at:

```nginx
upstream orders_v1 { server orders-v1:3000; }
upstream orders_v2 { server orders-v2:3000; }

server {
    listen 80;

    location /v1/ { proxy_pass http://orders_v1; }
    location /v2/ { proxy_pass http://orders_v2; }
}
```

Add a deprecation policy and it's complete: `Deprecation` / `Sunset`
response headers announcing the switch-off date, migration docs, and a
dual-running window long enough for your slowest customer. Versioning
isn't a code problem — it's a **traffic-routing** problem, which is why
it belongs at the edge.

### Try it in this lab

The repo's single upstream hides the pattern, but the challenge is
one `location` away: run a second compose service, add a `location /v2/`
block with its own upstream, and you have version routing on the same
door — the same trick, one `nginx -s reload` away.

## 4. Rate limiting, a level deeper

### Why limit at all

Four distinct jobs, often confused: **protect capacity** (shed load
before queues explode — see the utilization curve in
[SYSTEM-DESIGN.md](SYSTEM-DESIGN.md)), **fairness** (one noisy tenant
can't starve the rest), **cost control** (each request costs money), and
**abuse defense** (credential stuffing, scraping). Different jobs suggest
different keys and limits.

### The algorithms

**Token bucket** (this lab, step 07): tokens drip in at `rate`; each
request spends one; a bucket of `burst` tokens absorbs spikes. Allows
controlled bursts while enforcing an average rate — the reason it's the
default for APIs.

```text
rate=5r/s, burst=10, nodelay      →  30 instant requests: 11 pass, 19 rejected
   refill after 2 s               →  10 more tokens → 10 pass
```

**Leaky bucket** — requests enter a queue, leave at a constant rate.
Smooths bursts perfectly (great for protecting a fragile downstream),
but no burst headroom and adds queueing latency.

**Fixed window** — count per time slice. Simple, one integer; boundary
problem: 10 requests at 11:59:59 + 10 at 12:00:00 = an instant 2× spike.

```text
        window N              window N+1
   │ ─ 10 hits ─ │✂│ ─ 10 hits ─ │      ← 20 hits in one second, both
                                          windows individually "fine"
```

**Sliding window log** — timestamp every request, count the last N
seconds. Precise, no boundary spikes; memory grows with traffic.

**Sliding window counter** — weigh the previous window's count by
overlap: `count_now + count_prev × (overlap fraction)`. The practical
compromise most large APIs use.

| Algorithm       | Bursts           | Memory    | Best for                 |
| --------------- | ---------------- | --------- | ------------------------ |
| Token bucket    | allowed, bounded | 2 numbers | general APIs (the lab)   |
| Leaky bucket    | smoothed away    | small     | fragile downstreams      |
| Fixed window    | boundary spikes  | 1 integer | cheap, coarse            |
| Sliding log     | correct          | O(hits)   | precision, low volume    |
| Sliding counter | nearly correct   | small     | high volume, distributed |

### Choosing the key

The key decides who shares a bucket:

- **per IP** — the lab's `$binary_remote_addr`: trivial, but NATs
  collapse thousands of users into one bucket (and proxies make one user
  many IPs). This lab's curls all share one IP — the 429s prove it.
- **per API key / tenant** — the repo's challenge: fair, billable,
  survives NAT; requires key issuance.
- **per user / per endpoint / global** — finer fairness or a hard total
  ceiling; each level needs its own state.

### Where the limit lives

Edge (nginx/gateway/CDN) rejects **before work starts** — cheapest
possible rejection. In-app limits know business context (per-plan quotas)
but pay full request cost to say no. Databases limit as a last resort —
by falling over. Defense in depth: a global edge valve plus per-tenant
app limits is the standard shape.

### Being a polite 429

A bare 429 wastes the client's next attempt. Add the contract:

```text
HTTP/1.1 429 Too Many Requests
Retry-After: 2                          ← when to try again
X-RateLimit-Limit: 5                    ← the policy
X-RateLimit-Remaining: 0
X-RateLimit-Reset: 1730000000           ← epoch of refill
```

Well-behaved clients back off (ideally with jitter — thousands of clients
retrrying on the same schedule is a self-inflicted spike).

### Distributed limiting — the shared-state lesson again

`limit_req_zone … zone=per_ip:10m` keeps counters in nginx's shared
memory — **per nginx instance**. Scale nginx itself to three balancers and
each enforces 5 r/s _of its own traffic_: the real per-client limit drifts
up to ~15 r/s. The fix is the same idea as step 02's `zone`, one level
up: move the counters into a store every balancer shares (Redis, with
atomic `INCR`/token scripts) — or accept per-instance limits as an
approximation and set `rate/n`. State that lives in one process's memory
becomes wrong the moment there is more than one process; a load-balanced
load balancer is not exempt.

### In this lab

Step 07 runs the token bucket with the arithmetic visible: 30 parallel
requests → 11 × 200 / 19 × 429; after 2 s → 10 / 20. The third challenge
(`$http_x_api_key`) moves the key from IP to API key — swap one variable
in `limit_req_zone`, watch two clients get independent buckets.
