# The lab, step by step

Every step below was run against this exact stack (3 backends + nginx via
`make up`), and every output below is real, captured output. Your numbers
will differ in detail — counters continue across steps, hash assignments
and timings are machine-dependent — but the _shape_ of every result is the
point, and it will match.

Each step's probe commands also live in the header comment of its config
file in [`steps/`](../steps/). Switch steps with `make step s=…` — it
copies the config, validates it (`nginx -t`), and hot-reloads. Concepts
behind all of this: [BASICS.md](BASICS.md).

## Step 01 — Round Robin … and its surprise

```sh
make step s=1
for i in $(seq 1 6); do curl -s localhost:8080; done
```

```text
api1 · handled 3 requests
api1 · handled 4 requests
api1 · handled 5 requests
api1 · handled 6 requests
api1 · handled 7 requests
api1 · handled 8 requests
```

All six went to api1. Round robin should rotate — but the official nginx
image runs `worker_processes auto`: one worker per CPU core, and **each
worker keeps its own round-robin counter**. Every curl is a fresh
connection, scattered across workers, and a worker that hasn't served
anything yet starts counting at api1.

The response header confirms who really served you:

```sh
curl -si localhost:8080 | grep -i x-upstream
```

```text
X-Upstream: 172.20.0.2:3000
```

## Step 02 — The fix: a shared zone

```sh
make step s=2
for i in $(seq 1 6); do curl -s localhost:8080; done
```

```text
api1 · handled 11 requests
api2 · handled 2 requests
api3 · handled 1 request
api1 · handled 12 requests
api2 · handled 3 requests
api3 · handled 2 requests
```

One line changed — `zone biryani 64k;` in the upstream block — and the
rotation is perfect: api1, api2, api3, api1, api2, api3. The upstream
group's state now lives in memory shared by all workers instead of one
counter per worker. (The counters themselves survived: api1 was at 10
from step 01.)

State that lives in a single process's memory becomes wrong the moment
there is more than one process. Every later step keeps the zone.

## Step 03 — Weight: the strong machine works more

```sh
make step s=3
for i in $(seq 1 10); do curl -s localhost:8080; done | cut -d' ' -f1 | sort | uniq -c
```

```text
   6 api1
   2 api2
   2 api3
```

`weight=3` vs the others' default `weight=1` → 3/(3+1+1) of the traffic:
6 of 10, exactly. Weighting buys you heterogeneous fleets — the new big
box takes the extra load without unplugging the small ones.

## Step 04 — least_conn vs round robin, with a slow backend

Make api1 artificially slow, then push 30 requests through 4 at a time —
first on round robin (step 02):

```sh
make slow api=api1 ms=2000
make step s=2
time (seq 1 30 | xargs -P 4 -I{} curl -s localhost:8080 | cut -d' ' -f1 | sort | uniq -c)
```

```text
  10 api1
  10 api2
  10 api3
( seq 1 30 | xargs -P 4 -I{} curl -s localhost:8080 | cut -d' ' -f1 | )  0.10s user 0.12s system 3% cpu 6.122 total
```

Fair per request — 10 each — but ~6 seconds: every third request queues
behind api1's 2-second answers, and with 4 in flight everyone waits for
the slowest. Now the same workload under least_conn:

```sh
make step s=4
time (seq 1 30 | xargs -P 4 -I{} curl -s localhost:8080 | cut -d' ' -f1 | sort | uniq -c)
make normal api=api1
```

```text
   2 api1
  13 api2
  15 api3
( seq 1 30 | xargs -P 4 -I{} curl -s localhost:8080 | cut -d' ' -f1 | )  0.09s user 0.13s system 10% cpu 2.068 total
```

Same slow api1, same 30 requests: ~2 seconds, and the slow backend got
almost nothing. `least_conn` sends each request where requests finish
fastest — routing by _load_ instead of by _count_.

(Your exact split may read 2/14/14 like the original run of this lab —
same shape either way.)

## Step 05 — Sticky sessions by cookie hash

```sh
make step s=5
for u in sabrina jasim mithu rafiq; do echo -n "$u: "; \
  for i in 1 2 3; do curl -s -b "sid=$u" localhost:8080 | cut -d' ' -f1 | tr '\n' ' '; \
done; echo; done
```

```text
sabrina: api1 api1 api1
jasim: api1 api1 api1
mithu: api1 api1 api1
rafiq: api3 api3 api3
```

Same cookie → same backend, every time: `hash $cookie_sid consistent;`
routes by a hash of the cookie. The backend can keep per-user state (cart,
login) while the fleet stays stateless.

But look at the split: **three of the four users share api1**. Hashing
maps keys to servers — with few keys, the spread can be very uneven.
`consistent` (ketama) at least keeps the mapping _stable_: when a server
joins or leaves, only ~1/N of users move.

```sh
for i in $(seq 1 3); do curl -s localhost:8080 | cut -d' ' -f1; done
```

```text
api1
api2
api3
```

No cookie → empty hash key → round robin.

## Step 06 — Failover: dead backend, hung backend

### A dead backend

```sh
make step s=6
make stop s=api2
for i in $(seq 1 6); do curl -s -o /dev/null -w "%{http_code} " localhost:8080; done; echo
docker compose logs lb | grep -E "error|warn" | tail -2
```

```text
200 200 200 200 200 200
lb-1  | 2026/11/30 04:23:10 [warn] 162#162: *207 upstream server temporarily disabled while connecting to upstream, client: 192.168.65.1, server: , request: "GET / HTTP/1.1", upstream: "http://172.20.0.3:3000/", host: "localhost:8080"
lb-1  | 2026/11/30 04:23:10 [error] 162#162: *207 upstream timed out (110: Operation timed out) while connecting to upstream, client: 192.168.65.1, server: , request: "GET / HTTP/1.1", upstream: "http://172.20.0.3:3000/", host: "localhost:8080"
```

Six out of six 200s with api2 dead. The request meant for api2 failed to
connect; `proxy_next_upstream error timeout` moved it to the next
backend; the customer noticed nothing. The log pair shows the passive
health check at work — api2 got benched ("temporarily disabled") after
its failures. (On your machine the error may read `113: Host is
unreachable` or `111: Connection refused` — same meaning: the backend is
not reachable.)

Passive health checks need no probe traffic — real requests do the
judging. Benching is temporary: after `fail_timeout` (default 10s),
traffic probes it again.

```sh
make start s=api2
sleep 11
for i in $(seq 1 6); do curl -s localhost:8080; done | cut -d' ' -f1 | sort | uniq -c
```

```text
   2 api1
   1 api2
   3 api3
```

api2 served again — after its `fail_timeout` (default 10s) nginx let real
traffic probe it, and it took its turn back in the rotation.

### A hung backend

Harder: the backend accepts connections but never answers. Make api1
hang for 30s; nginx gives up reading after 3s and retries:

```sh
make slow api=api1 ms=30000
for i in $(seq 1 4); do curl -s -o /dev/null -w "%{http_code} %{time_total}s\n" localhost:8080; done
curl -s -X POST -o /dev/null -w "POST: %{http_code} %{time_total}s\n" localhost:8080
```

```text
200 0.003401s
200 3.009070s
200 0.007943s
200 0.006214s
POST: 504 3.010230s
```

The GET that landed on hung api1 took 3.009s — `proxy_read_timeout 3s`
fired, the request was retried on a healthy backend, and the customer got
a 200. After api1's failures its effective weight drops (max_fails=2
benches it for 15s), so the following GETs are fast again.

The POST that landed on api1 took 3.010s **and returned 504**. nginx does
not retry POSTs by default: api1 may have already written that order and
merely failed to answer — repeating it blindly could place the order
twice. Idempotency decides what may be automatically repeated. Run the
POST a few times: which backend it lands on is round-robin luck, and the
ones that miss api1 return 200 in milliseconds.

```sh
make normal api=api1
```

## Step 07 — Rate limiting: the token bucket, exact

```sh
make step s=7
seq 1 30 | xargs -P 30 -I{} curl -s -o /dev/null -w "%{http_code}\n" localhost:8080 | sort | uniq -c
sleep 2
seq 1 30 | xargs -P 30 -I{} curl -s -o /dev/null -w "%{http_code}\n" localhost:8080 | sort | uniq -c
```

```text
  11 200
  19 429
  10 200
  20 429
```

First burst: 11 pass — the bucket's 10 burst allowance plus 1 fresh
token. The 2-second pause refills ~10 tokens (5 r/s), so the second burst
passes 10. The token-bucket arithmetic from the theory, to the request.

`limit_req_status 429` makes the code honest: "you asked too much" —
without it nginx answers 503, which says "my fault" when it isn't. The
bucket state lives in the shared `zone=per_ip:10m` — step 02's lesson
again, or every worker would keep its own bucket and the limit would
multiply by the worker count.

## Step 08 — The backend learns the real client

```sh
make step s=8
curl -s localhost:8080
```

```text
api1 · handled 8 requests
x-forwarded-for: 192.168.65.1
```

The backend normally sees only nginx's container IP — every customer
identical. With `proxy_set_header X-Forwarded-For
$proxy_add_x_forwarded_for;` the backend now sees who nginx talked to
(here: Docker's gateway, your machine). And the chain:

```sh
curl -s -H "X-Forwarded-For: 203.0.113.9" localhost:8080
```

```text
api2 · handled 12 requests
x-forwarded-for: 203.0.113.9, 192.168.65.1
```

The client-sent hop is preserved and nginx _appends_ the address it saw.
The client can forge everything before your proxy — only the last entry
is yours, and only that one should be trusted. See
[PRODUCTION.md](PRODUCTION.md).

## Back to the start

```sh
make reset    # step 01 active again
```

Then try the [challenges](../README.md#challenges) — a fourth backend
with consistent-hash remapping, a `backup` server, and rate limiting per
API key.
