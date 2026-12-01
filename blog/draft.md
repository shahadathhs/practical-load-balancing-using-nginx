# Practical Load Balancing with Nginx: A Lab You Can Watch Work

#### Round robin, weights, least connections, sticky sessions, failover, and rate limits: eight Nginx configs you hot-swap while the load balancer runs, with every output captured live, including the surprise.

Every architecture diagram has the same box in the middle. Users on the left,
three servers on the right, and a little rectangle labeled **load balancer**.
Everyone can draw it. Almost nobody has watched one make a decision.

This article fixes that the only way that works: by running one. You will set
up a real load balancer with three real backends, then watch it route, share
state, prioritize, stick, fail over, and rate limit. Every command below is
one you type, and every output below is what actually came back.

## Part 0: Get the Lab Running (Two Minutes)

You need exactly two things installed: **Docker** and **curl**. No Node, no
Postgres, no nginx on your machine. The backends run inside containers, and
the load balancer is a container too. (On Windows, run this from WSL2.)

```sh
git clone https://github.com/shahadathhs/practical-load-balancing-using-nginx.git
cd practical-load-balancing-using-nginx
make setup
```

`make setup` checks the prerequisites, starts the stack with Docker Compose,
and loads step 01's config. When it finishes, four containers are running:

- **api1, api2, api3**: three plain Node backends, each listening on port
  3000 inside the container network. None of them publish a port to your
  machine.
- **lb**: nginx, the only container with a published port. You reach it at
  `localhost:8080`.

That layout is the first lesson, before any config: the backends live on a
private Docker network the outside world cannot touch. Only the load balancer
faces your machine. That is not a lab trick; it is how real deployments work,
and it is why the load balancer exists at all.

Make your first request:

```sh
curl localhost:8080
```

```text
api1 · handled 1 request
```

That one line is the whole lab in miniature. It tells you **who** served you
(api1) and **how many requests** that backend has handled since it started
(1). Every response in this lab identifies its server, which is what makes a
load balancer watchable: you always know which machine did the work.

![Cover infographic: a hand-drawn topology of the lab. A requests box on the
left points through the Nginx load balancer at :8080, which fans out three
arrows to api1, api2 and api3 on :3000, all inside a dashed boundary labeled
the private network; a note says only the LB faces the world, and a strip
along the bottom lists the eight configs: round robin, zone, weight,
least_conn, hash, failover, rate limit](images/nginx-lab.png)
_The whole lab: only the load balancer faces the world, and the backends live
on a private network it alone can reach._

## Part 1: How the Lab Switches Configs

All the teaching material lives in eight numbered files, `steps/01-round-robin.conf`
through `steps/08-forward-headers.conf`. Each one is a complete, self-contained
nginx config that could run alone. You switch between them while the load
balancer keeps running:

```sh
make step s=4
```

That command does three things, in this order:

1. **Copy**: the chosen step file is copied over `conf.d/biryani.conf`, the
   one config file nginx actually loads (the file is gitignored runtime state,
   so your experiments never dirty the repo).
2. **Validate**: `nginx -t` parses the new config first. A config with a typo
   never reaches the running balancer; the previous step stays active.
3. **Reload**: `nginx -s reload` tells the master process to start new
   workers on the new config. In-flight requests finish on the old config.
   Nothing is restarted, and no connection is dropped.

There are four more controls you will use in the experiments later:

```sh
make slow api=api1 ms=2000   # make one backend artificially slow
make normal api=api1         # restore its normal speed
make stop s=api2             # kill a backend completely
make start s=api2            # bring it back
```

Now you are ready. What is this machine you just started?

## Part 2: What a Load Balancer Is, in Six Lines

Here is the entire step 01 config, the one already serving your curls:

```nginx
upstream biryani {
    server api1:3000;
    server api2:3000;
    server api3:3000;
}

server {
    listen 80;

    location / {
        proxy_pass http://biryani;
        add_header X-Upstream $upstream_addr always;
    }
}
```

Read it line by line:

- `upstream biryani { ... }` defines a named group of backend servers. The
  group is called `biryani`, and it has three members.
- Each `server` line is one backend: a host and a port on the private
  network. Note there are no IPs anywhere, just Docker service names.
- `listen 80` is the port nginx listens on inside its container. Docker
  publishes it to your machine as `:8080`.
- `proxy_pass http://biryani` is the actual load balancing: every request
  that reaches this `location` is forwarded to the upstream group, and nginx
  picks which member.
- `add_header X-Upstream $upstream_addr always` is a learning aid this lab
  adds: every response carries a header telling you which backend served it.

That is the whole machine: an upstream group and one `proxy_pass`. Everything
else you will do is **policy**: which backend, when, and what happens when
one of them fails. Policy is where the engineering lives, and the remaining
steps are one policy decision each.

## Part 3: Round Robin, and Its Surprise

**The idea.** Round robin is the default distribution policy: go down the
list of backends, one request each, wrap around to the top. With three
backends and six requests, you expect `api1, api2, api3, api1, api2, api3`.

**The test.**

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

All six hit **api1**. Round robin did not rotate at all.

**Why.** You need one piece of nginx architecture here: nginx runs a master
process plus a set of **worker processes** that actually serve requests, and
the official image sets `worker_processes auto`, meaning one worker per CPU
core of your machine. Each worker is a separate operating system process with
its own private memory.

The round-robin position, the "who is next" counter, is ordinary state. It
lives in each worker's private memory. And every `curl` opens a brand-new
connection, which the operating system hands to whichever worker is free. A
worker that has never served a request starts counting from the top of the
list: api1.

So six fresh connections land on workers that are all positioned at api1, and
you get api1 six times. The rotation you expected only appears within a
single worker.

You can see who really served you in the response header:

```sh
curl -si localhost:8080 | grep -i x-upstream
```

```text
X-Upstream: 172.20.0.2:3000
```

![Flowchart sketch: six curls flow into a box labeled one worker per CPU
core, each worker keeping its own counter, then to an api1 box outlined in
red that serves all six; a dashed purple branch shows the fix, the line
zone biryani 64k that makes one counter shared by all workers, and a strip
below shows the resulting rotation api1, api2, api3, api1, api2,
api3](images/round-robin-surprise.png)
_The surprise and its one-line fix: per-worker counters scramble round robin,
and a shared zone unscrambles it._

## Part 4: The Fix Is One Line of Shared State

The problem is not round robin. The problem is that the counter lives in one
process's private memory, and there are many processes. So the fix is to move
the counter into memory that all workers share:

```nginx
upstream biryani {
    zone biryani 64k;   # ← the entire fix
    server api1:3000;
    server api2:3000;
    server api3:3000;
}
```

`zone biryani 64k` allocates 64 kilobytes of shared memory and moves the
upstream group's run-time state into it: the rotation counter, and later the
failure counts and rate-limit buckets you will meet in parts 7 and 8. Every
worker reads and writes the same memory, so there is exactly one counter.

**The test.**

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

A perfect rotation: api1, api2, api3, api1, api2, api3. (The counters carried
over from part 3, which is why api1 starts at 11.)

**Remember this one:** state that lives in a single process's memory becomes
wrong the moment there is more than one process. It is the reason for the
`zone` line here, it returns in the rate limiter, and it will bite you in
every system you ever run with more than one of anything. Every later step
keeps the zone.

## Part 5: Weight, When the Machines Are Not Equal

**The problem.** Round robin treats the backends as equals. In real fleets
they are not: one machine is newer and faster, or bigger, and you want it to
carry proportionally more load.

**The policy.** Give the strong machine a bigger `weight`:

```nginx
upstream biryani {
    zone biryani 64k;
    server api1:3000 weight=3;
    server api2:3000;
    server api3:3000;
}
```

Every backend defaults to `weight=1`. nginx distributes requests across the
weights, so api1's `3` versus `1` and `1` means it receives 3/(3+1+1) of the
traffic.

**The test.**

```sh
make step s=3
for i in $(seq 1 10); do curl -s localhost:8080; done | cut -d' ' -f1 | sort | uniq -c
```

```text
6 api1
2 api2
2 api3
```

Six, two, two: exactly the 60/20/20 the weights promise. This is how you
build a heterogeneous fleet: the new big box takes the extra load without
unplugging the small ones.

## Part 6: `least_conn`, When the Requests Are Not Equal

**The problem.** Weight fixed unequal machines, but it is still counting:
every backend receives the same _number_ of requests. Real requests do not
cost the same. One returns in 5 milliseconds, another runs a report for 2
seconds. If the slow requests pile onto one backend, counting fairness
becomes waiting unfairness.

**The policy.** `least_conn` stops routing by count and routes by load: each
new request goes to the backend with the fewest **in-flight connections**,
meaning requests that have started but not finished. Fast backends free up
sooner, so they naturally collect more work:

```nginx
upstream biryani {
    zone biryani 64k;
    least_conn;
    server api1:3000;
    server api2:3000;
    server api3:3000;
}
```

**The experiment.** Make api1 artificially slow (2 seconds per response),
then push 30 requests through, four at a time. First under round robin
(step 02):

```sh
make slow api=api1 ms=2000
make step s=2
time (seq 1 30 | xargs -P 4 -I{} curl -s localhost:8080 | cut -d' ' -f1 | sort | uniq -c)
```

```text
  10 api1
  10 api2
  10 api3
( ... )  0.10s user 0.12s system 3% cpu 6.122 total
```

Ten requests each, perfectly fair per count, and **~6 seconds** end to end.
Why: every third request is assigned to slow api1, where it queues behind
api1's 2-second answers. With four requests in flight at once, everyone waits
for the slowest one to finish.

Now switch the policy and repeat the exact same workload:

```sh
make step s=4
time (seq 1 30 | xargs -P 4 -I{} curl -s localhost:8080 | cut -d' ' -f1 | sort | uniq -c)
make normal api=api1
```

```text
   2 api1
  13 api2
  15 api3
( ... )  0.09s user 0.13s system 10% cpu 2.068 total
```

Same slow api1, same 30 requests, same four-in-parallel: **~2 seconds**, and
the slow backend received almost nothing. api1's in-flight count stays pegged
while it grinds through its 2-second answers, so every new request skips it.
Routing by load instead of by count cut the same workload from 6.1 seconds to
2.1.

## Part 7: Sticky Sessions with `hash`, and the Price

**The problem.** Some state lives in the backend: a login session, a
shopping cart. Those only work if the same customer keeps landing on the same
backend, and you do not want to build sticky infrastructure to get it.

**The policy.** Instead of distributing by turn or by load, distribute by
identity: hash something the customer sends, like a session cookie, and let
the hash pick the backend:

```nginx
upstream biryani {
    zone biryani 64k;
    hash $cookie_sid consistent;
    server api1:3000;
    server api2:3000;
    server api3:3000;
}
```

`hash $cookie_sid consistent` computes a hash of the `sid` cookie and maps it
onto the backends. Same cookie, same hash, same backend, every time. The
`consistent` keyword is ketama consistent hashing, and it matters when the
fleet changes: add or remove a backend and only about 1/N of the keys move to
a new server, instead of nearly all of them.

**The test.** Four "customers", each sending their own cookie three times:

```sh
make step s=5
for u in sabrina jasim mithu rafiq; do echo -n "$u: "; \
  for i in 1 2 3; do curl -s -b "sid=$u" localhost:8080 | cut -d' ' -f1 | tr '\n' ' '; \
done; echo; done
```

```text
sabrina: api1 api1 api1
jasim:   api1 api1 api1
mithu:   api1 api1 api1
rafiq:   api3 api3 api3
```

Same cookie, same backend, every single time. The backend can keep the cart
and the login while the fleet stays stateless.

**The price.** Look at the spread: three of the four customers share api1.
Hashing maps _keys_ to servers, and with few keys the mapping is uneven by
luck. A million customers would even it out; four do not. And one warning
before production: the sibling directive `ip_hash` hashes the client IP
instead of a cookie, which sounds safer, but behind one office NAT or one
mobile carrier everyone shares one IP and would pile onto a single backend,
exactly like this.

(No cookie sent? The hash key is empty, and nginx quietly falls back to
round robin.)

![Hand-drawn zone chart: a green row for round robin (the default: even
machines, even requests), a blue row for weight (machines uneven, weight=3
gives a 6/2/2 split over ten), an orange row for least_conn (cost uneven,
measured 6.1 seconds to 2.1 seconds on the same load), and a purple row for
hash (sessions must stick, same cookie same backend, consistent hashing moves
only about 1/N of keys)](images/algorithm-zones.png)
_Pick the algorithm by what is uneven in your system: machines, request cost,
or sessions. There is no best, only the fit._

## Part 8: Failover, a Dead Backend and a Hung One

This is where a load balancer earns its keep, and there are two different
ways for a backend to be broken, with two different answers.

Both answers in this lab are **passive health checks**: no probe traffic, no
`/health` pings. Real requests do the judging, and misbehaving backends get
benched by their own failures.

### The dead backend: connection refused

**What happens mechanically.** The request meant for api2 fails to connect,
instantly. nginx, configured with `proxy_next_upstream error timeout`,
immediately hands the request to the next backend in the group. The customer
gets a 200 and never knows. And after enough failures, api2 is benched
(skipped entirely) for a while, then let back in.

**The test.**

```sh
make step s=6
make stop s=api2
for i in $(seq 1 6); do curl -s -o /dev/null -w "%{http_code} " localhost:8080; done; echo
```

```text
200 200 200 200 200 200
```

Six out of six 200s with a backend dead and gone. The directives doing that
work:

```nginx
location / {
    proxy_pass http://biryani;
    add_header X-Upstream $upstream_addr always;

    # fail fast instead of hanging along with the backend
    proxy_connect_timeout 2s;
    proxy_read_timeout 3s;

    # on connect error or timeout, try the next backend:
    # safe for GET, not for POST
    proxy_next_upstream error timeout;
}
```

- `proxy_connect_timeout 2s`: give up _connecting_ after 2 seconds, instead
  of hanging along with a dead backend.
- `proxy_next_upstream error timeout`: on a connect error or a timeout, try
  the next backend instead of failing.

The passive check shows up in the logs as it happens:

```text
lb-1 | [warn] *207 upstream server temporarily disabled while connecting to upstream
```

That is api2 being benched. How long it stays benched is tunable per backend:

```nginx
upstream biryani {
    zone biryani 64k;
    # api1 needs 2 failures inside 15s to be benched; api2/api3 keep the
    # nginx defaults (max_fails=1 fail_timeout=10s)
    server api1:3000 max_fails=2 fail_timeout=15s;
    server api2:3000;
    server api3:3000;
}
```

`max_fails` failures within `fail_timeout` seconds benches the backend for
another `fail_timeout` seconds, after which real traffic probes it again.
Bring api2 back and watch it rejoin on its own:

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

api2 is serving again, no human touched anything.

### The hung backend: accepts, never answers

**Why this one is harder.** A hung backend _accepts_ the connection, so the
connect timeout never fires and the retry never triggers. The request just
sits there, waiting forever. The answer is a read timeout: `proxy_read_timeout 3s`
gives up on the backend's silence. But then nginx faces a question it cannot
answer alone: is it safe to _repeat_ this request on another backend?

**The test.** Make api1 hang for 30 seconds, then fire GETs and one POST:

```sh
make slow api=api1 ms=30000
for i in $(seq 1 4); do curl -s -o /dev/null -w "%{http_code} %{time_total}s\n" localhost:8080; done
curl -s -X POST -o /dev/null -w "POST: %{http_code} %{time_total}s\n" localhost:8080
make normal api=api1
```

```text
200 0.003401s
200 3.009070s
200 0.007943s
200 0.006214s
POST: 504 3.010230s
```

Read them line by line:

- The three fast 200s landed on healthy backends.
- The 200 that took **3.009 seconds** landed on hung api1. The read timeout
  fired at 3 seconds, nginx retried the request elsewhere, and the customer
  got a 200 anyway. (After api1's failures, its weight effectively drops and
  it gets benched for a while, which is why the requests after it are fast
  again.)
- The POST that took 3.010 seconds returned **504**, not 200. nginx does not
  automatically retry POSTs: the backend may have already written that order
  and merely failed to answer, and repeating it blindly could place the order
  twice.

That last point is a rule you will carry everywhere: **idempotency decides
what may be automatically repeated.** A GET is safe to repeat, a POST is not.
You can force POST retries with the `non_idempotent` flag on
`proxy_next_upstream`, and you should think hard before you do. Every proxy,
queue, and retry loop you ever build has this same rule inside it.

(Which request lands on the hung backend is round-robin luck; run the POST a
few times and you will catch the 504.)

![Hand-drawn comparison of two failure modes: a green panel for a dead
backend that fails to connect instantly, gets benched as temporarily
disabled while proxy_next_upstream moves the request on, and customers still
get six 200s out of six curls; an orange panel for a hung backend where
proxy_read_timeout 3s fires, GETs are retried elsewhere and return 200 in
about 3 seconds while POSTs return 504 and are never auto-retried because
the order may already be written](images/failure-modes.png)
_Dead is easy: fail fast, bench, move on. Hung is where the design lives, and
GETs are the only thing safe to repeat._

## Part 9: Rate Limiting, a Token Bucket You Can Watch

**The idea first.** A token bucket is a bucket that holds at most _burst_
tokens and refills at _rate_ tokens per second. Every request must take one
token to pass. An empty bucket means the request is rejected. A burst of
traffic spends the bucket down; a quiet period refills it. Small steady
traffic always passes; a flood gets trimmed.

**The policy.**

```nginx
limit_req_zone $binary_remote_addr zone=per_ip:10m rate=5r/s;

server {
    listen 80;

    location / {
        limit_req zone=per_ip burst=10 nodelay;
        limit_req_status 429;

        proxy_pass http://biryani;
        add_header X-Upstream $upstream_addr always;
    }
}
```

Line by line:

- `limit_req_zone $binary_remote_addr zone=per_ip:10m rate=5r/s` creates the
  bucket factory: one bucket per client IP, each refilling at 5 tokens per
  second, with all the bucket state stored in 10 MB of shared memory. That
  `zone` word is part 4's lesson again: without shared memory, every worker
  would keep its own buckets and your limit would quietly multiply by the
  worker count.
- `limit_req zone=per_ip burst=10 nodelay` applies the bucket to this
  location. `burst=10` is the bucket capacity, and `nodelay` means burst
  tokens are spent immediately rather than making requests trickle through a
  queue.
- `limit_req_status 429` sets the rejection code to 429, "too many requests".
  The default is 503, "service unavailable", which tells the customer the
  problem is yours when it is actually theirs.

**The test.** 30 parallel requests, a 2-second pause, 30 more:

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

**Check the arithmetic.** First burst: the bucket's 10 tokens of capacity
plus 1 freshly refilled token = 11 requests pass, 19 are rejected with 429.
The 2-second pause refills about 10 tokens at 5 per second, so the second
burst passes exactly 10. The theory and the run agree to the request.

## Part 10: Teaching the Backend Who the Customer Is

**The problem.** As far as the backend can see, every request comes from
nginx's container IP. Every customer looks identical. Logs, per-customer
rate limits, and audit trails would all be blind.

**The policy.** One header line:

```nginx
location / {
    proxy_pass http://biryani;
    add_header X-Upstream $upstream_addr always;

    # pass the real client address upstream (append, don't invent)
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
```

`$proxy_add_x_forwarded_for` expands to "whatever X-Forwarded-For the client
sent, plus the address nginx actually saw". Append, never invent.

**The test.**

```sh
make step s=8
curl -s localhost:8080
```

```text
api1 · handled 8 requests
x-forwarded-for: 192.168.65.1
```

(192.168.65.1 is Docker's gateway, your machine, exactly as it should be.)
And the chain grows hop by hop. Send a forged hop and watch it survive:

```sh
curl -s -H "X-Forwarded-For: 203.0.113.9" localhost:8080
```

```text
api2 · handled 12 requests
x-forwarded-for: 203.0.113.9, 192.168.65.1
```

The client-sent part is preserved, and nginx appended the address it actually
saw. Which is the trust rule: a client can forge everything before your
proxy. Only the last entry is yours, and only that one should be logged.

## The Lab's Commands, in One Place

Everything the article used:

- `make setup`: first-time setup, starts the stack on step 01
- `make up` / `make down` / `make reset`: start, stop, or return to step 01
- `make step s=…`: switch the active config (number or full path) with
  validate and hot-reload
- `make slow api=api1 ms=2000` / `make normal api=api1`: artificial backend
  delay, and undo
- `make stop s=api2` / `make start s=api2`: kill and revive a backend
- `make logs s=lb`: tail the load balancer's logs
- `make validate-confs` / `make check`: validate all configs / run all
  quality gates

And the two probe patterns you will reuse everywhere:

```sh
# which backend served what?
for i in $(seq 1 6); do curl -s localhost:8080; done | cut -d' ' -f1 | sort | uniq -c

# how long does a burst of 30 take, four at a time?
time (seq 1 30 | xargs -P 4 -I{} curl -s localhost:8080 | cut -d' ' -f1 | sort | uniq -c)
```

## What Changes in Production

The lab is honest but small. Four things actually change:

- **The balancer is now your single point of failure.** If nginx dies, the
  door is gone no matter how healthy the backends are. Two load balancers
  with one floating IP (keepalived style), or a managed cloud LB.
- **TLS terminates at the load balancer.** `listen 443 ssl` on nginx; clients
  talk TLS to the door, plain HTTP inside the private network. Certificates
  are renewed once, at the front.
- **Passive health checks are the free version.** Open-source nginx has no
  active `/health` polling; that's nginx Plus, HAProxy, Envoy, or a managed
  LB. Passive is free and immediate, but the first request after a failure
  pays the timeout.
- **Nginx resolves `api1:3000` once, at reload.** An auto-scaling fleet
  changes IPs by the minute, so you need config generation + reload, runtime
  DNS upstreams, or a managed LB with a registration API.

## The Whole Point

If you keep one diagram from this article, keep this:

![Hand-drawn flow of one request passing through three question cards: a
green card asking what's uneven (round robin and weight, least_conn and
hash), an orange card asking what broke (retry GETs elsewhere, bench the
backend, POSTs never repeat), a purple card asking what's the rate (token
bucket to 429, honest, not 503), and a white strip below reading: and every
answer needs shared state (zone)](images/mental-model.png)
_One request, three questions: every directive answers one of them, and
every answer needs shared state._

A load balancer is not a box. It is a policy engine, and every directive is
a decision about **which information counts**: the count, the load, the key,
the failure, the rate. Nginx's defaults are good; that is exactly why it is
worth watching them fail to be perfect, one hot-swapped config at a time.

The next interviewer draws the box. You will have run it: you know why round
robin scrambles across workers, what a shared zone actually shares, when
least_conn beats weights by three seconds, why the POST got a 504 while the
GET got a 200, and why the rate limiter's arithmetic came out exact.

Run the lab. Break the backends. `make stop s=api2` and watch the customers
never notice.

**Source code:** [practical-load-balancing-using-nginx](https://github.com/shahadathhs/practical-load-balancing-using-nginx).
Three backends, one Nginx, eight configs, and three challenges after them
(a fourth backend under consistent hash, a `backup` server, per-API-key rate
limits). `make setup` and you are probing.

**Related:**

- [Docker Explained Through a Real Backend Application](https://medium.com/@shahadathhs/docker-explained-through-a-real-backend-application-4ee7a422dd38),
  the natural predecessor: containerize the backends first, then spread the
  load across them.
- [Useful Networking Commands for Deployment & Troubleshooting](https://medium.com/@shahadathhs/useful-networking-commands-for-deployment-troubleshooting-30b904c59657),
  for when the door itself is the problem: DNS, ports, firewalls, TLS from
  the command line.

_Which backend gets your traffic, and what happens the day it doesn't answer?
Find me on Medium at @shahadathhs._
