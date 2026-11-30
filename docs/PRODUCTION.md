# From the lab to production

The lab is honest but small. This page is what actually changes when the
load balancer faces real customers.

## The load balancer itself is a server — and now the single point of failure

If nginx dies, the door is gone no matter how healthy the backends are.
The lab hides this because Docker restarts it for you. Real answers:

- **Two load balancers, one floating IP** (VRRP/keepalived style): active
  answers, passive waits, they swap on failure.
- **A managed cloud load balancer**: redundancy is the provider's problem.

## HTTPS terminates at the load balancer

`listen 443 ssl` plus certificates, on nginx — clients talk TLS to the
door, plain HTTP inside the private network. Doing TLS once, at the front,
is the standard pattern; the backends never see certificate renewal.

## Active health checks need more than open-source nginx

The lab's failover is **passive**: real traffic discovers the failure.
Free nginx has no `location /health` polling — that's nginx Plus, HAProxy,
Envoy, or a managed cloud LB. Passive is free and immediate but the first
request after a failure pays the timeout; active catches the backend
before any customer does.

## Names, IPs, and auto-scaling

nginx resolves `api1:3000` to an IP **once, at startup/reload**, and
caches it. In the lab the containers are static — in production an
auto-scaling fleet changes IPs by the minute:

- reload nginx when the membership changes (config generation + reload,
  what most home-grown setups do),
- use a runtime `resolver` (DNS-based upstreams) so nginx re-resolves,
- or hand the problem to a managed LB, which takes registration/deregistration
  as an API.

This is also why the `api4` challenge needs both a compose service _and_
a config change — new name, new DNS entry.

## The backend's view of the customer

Every backend sees the load balancer's IP. Logging, rate limits, and abuse
detection need the real address: `X-Forwarded-For` (step 08), appended by
each proxy. The chain is only trustworthy from your own proxy inward —
everything a client sent can be forged. Record the entry _your_ nginx
appends.

| Topic          | Self-run nginx / HAProxy                        | Managed cloud LB                          |
| -------------- | ----------------------------------------------- | ----------------------------------------- |
| Control        | every knob (this whole lab)                     | the knobs the provider exposes            |
| Your work      | run, patch, monitor, keep two of them alive     | provider's job                            |
| Scaling the LB | yours (floating IP pair, DNS rotation)          | built in                                  |
| Cost           | machines + people's time                        | hourly + per-traffic billing              |
| Fits best      | own datacenter, special routing rules, learning | most cloud applications, especially early |

## A production-ish checklist

- [ ] TLS at the load balancer, HTTP behind it
- [ ] two load balancers (or managed) — no single door
- [ ] `X-Forwarded-For` logged on the backends (the appended hop)
- [ ] health checks active, timeouts tuned (`proxy_read_timeout` to the
      slowest legitimate request, not beyond)
- [ ] rate limits per API key, not just per IP
- [ ] sticky sessions only if the app truly needs them (they fight even
      spreading and rolling deploys)
- [ ] an observability path for `X-Upstream`-style facts (which backend
      served what) — the lab's `add_header X-Upstream` trick, but in logs
