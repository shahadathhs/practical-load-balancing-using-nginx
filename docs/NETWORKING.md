# Networking & API design — through this lab

The transport and protocol layer a load balancer lives on, and the API-edge
patterns that grow next to it. Each topic ends where the lab demonstrates
it. Concepts: [BASICS.md](BASICS.md) · walkthrough: [LAB.md](LAB.md) ·
system-design ideas: [SYSTEM-DESIGN.md](SYSTEM-DESIGN.md).

## TCP, UDP, and HTTP/1.1 → HTTP/3

**TCP** gives you a connection: ordered, reliable, congestion-controlled
bytes — at the cost of a handshake and retransmission waits. **UDP** sends
datagrams and promises nothing — perfect when speed beats completeness
(DNS, live video, game packets).

HTTP rides on that choice, and its versions changed how connections behave:

| Version  | Transport     | Connections                                              |
| -------- | ------------- | -------------------------------------------------------- |
| HTTP/1.1 | TCP           | one request at a time per connection                     |
| HTTP/2   | TCP           | many parallel requests multiplexed on one                |
| HTTP/3   | QUIC over UDP | like HTTP/2, plus 0-RTT and no TCP head-of-line blocking |

Why a load balancer cares: with HTTP/1.1, browsers open many short
connections — exactly what the lab's six curls look like, and why per-worker
state surprised us in step 01. With HTTP/2 and HTTP/3, clients hold **fewer,
longer-lived** connections: request distribution shifts from
"connection-per-request" to "requests over established connections", and
connection-level state (step 05's hashing, `least_conn`'s in-flight counts)
behaves differently. An L7 balancer like nginx _terminates_ the client's
HTTP and opens its own upstream connections — which is why it can route
per request, not per connection.

## WebSockets, long polling, and SSE

Plain HTTP is pull-only: the client asks, the server answers. Push needs
one of three tricks:

- **Long polling** — the server holds the request open until there's
  something to send, then answers and the client immediately re-asks.
  Ordinary HTTP; works everywhere; wasteful.
- **SSE** (Server-Sent Events) — one long-lived response stream, server to
  client only. Simple, auto-reconnecting, HTTP-native.
- **WebSocket** — an HTTP `Upgrade` handshake, then a bidirectional pipe
  that is no longer HTTP.

The load-balancing consequences are real:

- connections live for **minutes or hours**, not milliseconds —
  `least_conn` and round robin see a completely different picture
- long-lived state (the WebSocket session) sits on _one_ backend —
  sticky routing (step 05) is usually required
- `proxy_read_timeout 3s` (step 06) would kill every idle push connection;
  real setups exempt or raise it for those paths
- passive health checks go quiet — no traffic doesn't mean no users

## API Gateway vs load balancer

The classic confusion, resolved in one table:

|                     | Load balancer                | API gateway                                                      |
| ------------------- | ---------------------------- | ---------------------------------------------------------------- |
| Core job            | spread traffic across a pool | policy at the API edge                                           |
| Operates on         | requests / connections       | API semantics: paths, keys, quotas                               |
| Typical features    | algorithms, health checks    | auth, rate limits, versioning, routing, transformation, metering |
| Question it answers | "who handles this?"          | "is this request allowed, and where does this API live?"         |

They layer rather than compete: real systems put a gateway (or a mesh of
them) in front of internal balancing. And the line blurs — this repo's
nginx is doing gateway work already: step 07 applies a per-client rate
limit, and `proxy_next_upstream` is resilience policy, not just routing.

**Versioning** is the most gateway-shaped concern: `/v1/…` vs `/v2/…`
paths (or headers) deciding which backend pool serves a request. The lab's
single upstream makes it invisible — but adding a `location /v2/` block
with its own `upstream` is exactly how version routing looks in nginx.

## Rate limiting, a level deeper

BASICS.md covers the token bucket this lab runs (step 07: `rate=5r/s`,
`burst=10 nodelay`). The wider landscape:

| Algorithm            | Behavior                              | Weakness                    |
| -------------------- | ------------------------------------- | --------------------------- |
| token bucket         | steady drip, allows controlled bursts | needs tuning (rate + burst) |
| leaky bucket         | smooths to a constant outflow         | no burst headroom           |
| fixed window         | count per minute/hour                 | burst at window boundaries  |
| sliding window / log | rolling count, precise                | more state to keep          |

Where to key the limit is a policy decision: per IP (this lab — but every
curl shares one IP, and so does everyone behind one NAT), per API key
(the repo's third challenge), per endpoint, per tenant. And _where_ it
lives matters: at the edge (nginx, gateway) rejects cheaply before work
starts — the alternative is discovering overload by latency, which is
[SYSTEM-DESIGN.md](SYSTEM-DESIGN.md)'s queueing story in disguise.
