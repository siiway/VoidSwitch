# Nodes & Node Groups

**Nodes** are the egress hops the gateway uses to connect to upstream providers. The old "Proxies"
concept was replaced by a **node + node group** system. The **Nodes & Node Groups** page is **staff-only**.

## Node types

Each node has a **type** that determines how it makes its egress connection:

- **direct** — use the gateway process's own network and connect directly.
- **http** — an HTTP forward proxy.
- **socks5** — a SOCKS5 proxy.
- **agent** — a voidswitch-agent relay, authenticated by token.

## Adding nodes

One node per line; an inline `#` adds a comment:

```text
http://user:pass@host:port
socks5://host:port # Tokyo line
http+agent://host:port?token
direct
```

Whatever follows `#` becomes the node's note. Unrecognised schemes are rejected.

## Manual probe

The probe button on a node requests the probe URL **through that node's own egress** (the node group's
`probe_url`, else the global `node_default_probe_url`). Any HTTP response, including 401, counts as
reachable; the result shows the HTTP status, latency, or the failure reason. A passing probe restores a
disabled node; a failing one records the reason without changing the node's status.

## Node groups

A **node group** is a freely-created set of nodes that decides which egress paths a request can take.
A group picks nodes from the global pool; groups do not inherit from one another.

Each group can set its own `probe_url` and `probe_interval_seconds` for idle health checks.

### Dynamic ordering & failover

Nodes within a group are ordered by health/latency:

- The ordering uses **EWMA latency + failure score**, whose weights are adjustable in Settings
  (`node_rank_alpha/beta/gamma`, with a decay half-life `node_rank_ewma_half_life_seconds`).
- Requests walk the ordered list front-to-back. They fall back to the next unique egress route only for
  connection, DNS, TLS, proxy, or protocol failures before response headers arrive. A timeout while waiting for response headers (a slow upstream) is not retried on another node, so the upstream is not asked twice.
- Receiving any HTTP response headers, including for a 5xx response, means node connectivity succeeded.
  HTTP errors are handled by provider/route-upstream policy and do not rotate nodes at this layer.
- Maximum network attempts per provider request defaults to `3`, including the initial attempt, and is
  capped by the number of unique available routes. A connection error is returned when every route fails
  or the budget is exhausted. `max_proxy_failures` controls the failure threshold before a node is disabled.

### Automatic resurrection

A node marked failed (`status=disabled`) is **probed periodically through its own egress path**
(`node_probe_interval_seconds`). The probe URL comes from the node group's `probe_url` when set, and
falls back to the global `node_default_probe_url`; if neither is set the probe is skipped. Any HTTP
response counts as reachable — 5xx included, since the question is whether the proxy is alive, not
whether the probe URL is happy. Success restores the node and clears its failure count; failure
increments it and records the reason in `disabled_reason`. Every probe writes a node health sample,
which is what feeds the **probe trend** column on the Nodes page.

The task disables itself when **proxy switching** is off: an external proxy handles egress and there
is no pool to probe.

### Pinned nodes

In a node group's expanded member list, any node can be **pinned**: pinned nodes **always lead the list**
and are ranked independently of the quality score (they are still ordered by score among themselves).
This makes it easy to force certain nodes to be tried first (e.g. a high-quality dedicated line) without
tweaking their latency/failure metrics. The node-group page no longer offers manual drag-to-reorder —
ordering is determined entirely by the dynamic score above (plus pinning).

### Empty group → direct (lockout-proof)

Requests from a node group with **no usable nodes** **degrade to a direct connection**. No matter how
badly a routing setup is configured, it can never lock an operator out — this is by design; the
**System group / login token** protects login.

### The System node group

The **System group** is the one special group among node groups and carries system requests:

- Prism OAuth, models.dev sync, balance probing, and OAuth token refresh.

Only owner / co-owner may edit its nodes. An empty System group → direct (so login / OAuth always works).

### A provider's OAuth requests

For providers with a subscription OAuth sign-in (Claude Code, Codex, Grok Build), the **login, the device flow and
token refresh** leave through the node group set on the provider (the default group when none is set), exactly like
its normal requests, and fall back along the same order. When the auth endpoint answers `403` for the server's region
(OpenAI's `unsupported_country_region_territory`, for instance), the next node is tried automatically.

### Default node group

Providers with no explicit group use the **default node group**.

## Proxy switching turned off

If **proxy switching** is disabled in settings (`proxy_switching_enabled=false`, because an external proxy
such as mihomo already handles egress), the routing system is off: every request uses a single
**static proxy URL** (`static_proxy_url`, or the `HTTP(S)_PROXY` environment variables, or direct when
none is set). In this mode there is **no failover** and no auto-disabling of nodes. When routing is off,
the Proxies (nodes) tab is hidden from the navigation.

The token exchange and refresh for Claude Code subscription OAuth follow the same mode: when the static
proxy URL has a value, that proxy is used; when it is empty, the process environment's
`ALL_PROXY` / `HTTPS_PROXY` / `HTTP_PROXY` is used; only when none are set does it connect directly.
