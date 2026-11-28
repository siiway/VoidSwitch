# Logs and usage

VoidSwitch records every request so you can see what happened and how much was used.

## Stats

The **Stats** page shows usage analytics. Members view **their own** traffic; staff view platform-wide totals broken down by user, token, model, and provider,
across day, week, month, and year windows.

From top to bottom the page shows:

- **Summary** — total requests, successes / failures, tokens used, and the **success rate**.
- **Performance** — **average time-to-first-token (TTFT)**, **average latency**, and **average tokens per request**.
  TTFT is measured from when the gateway initiates the upstream request to when the first *real content token* arrives (streamed requests; control frames are ignored).
  Average latency uses the database-recorded `started_at → finished_at` span.
- **Request quality** — **streamed / non-streamed** request counts and the **status-code distribution** (how often each status code occurred).
- **Over time** — a time series of requests and tokens, with an extra **average TTFT** column per period.
- **By user / By token / By model / By provider** — usage rankings per dimension; click an entry to open the corresponding requests in the log browser.

In the staff **by user** breakdown, usernames are clickable: clicking one opens a popup with that user's **activity heatmap**
(the same heatmap as at the bottom of the dashboard — daily token usage, cumulative / peak, longest task duration, and streak).

## Logs

The **Logs** page has two views:

- **Requests** — one row per gateway call: time, **user** (the user on the first line, the token that user's
  request used underneath), model, client IP, request status, status code, TTFT, **request duration**,
  token counts, retry count, and any error. Members only see their own requests; staff see everyone's.
  Every cell uses the compact type scale, and both the request status and the status code are clickable filters. IPv6 addresses are truncated with `…` in the cell — hover for the full address;
  the ID never wraps. The request duration is the `started_at → now` span, ticking up every second **only while the live log stream is connected**
  (see "Live log stream (SSE)" below); while a request is **in progress** without a live stream it shows `—`. Once finished it freezes to `started_at → finished_at`. **TTFT** is only meaningful for streamed requests:
  it measures the time from when the gateway initiates the upstream request to when the first *real content token*
  arrives (ignoring control frames such as `message_start` / `ping`), not the time to the first network byte.
- **Audit** *(staff)* — an administrative record of who changed what.

Use filters to narrow the results, and use the paginator to browse pages:

- **Request** logs can be filtered by **model**, **user**, **token** (all "search + select" dropdowns where you can type a keyword to filter and then select),
  **provider** (a plain dropdown selection), **client IP** (free text — partial match, `*` / `?` wildcards supported, e.g. `10.0.*`),
  **status code** (free text), and **request status** (a dropdown:
  in progress / completed / cancelled / error / terminated). For the status code you can enter a specific number (e.g. `404`),
  or enter just a single digit `2` / `3` / `4` / `5` and blur the field, and it will be auto-completed to `2xx` / `3xx` / `4xx` / `5xx`,
  matching all status codes in that class.
- **Audit** logs can be filtered by **scope**, **action**, **target type**, **actor** (search + select), and **IP** / **User-Agent**
  text. IP and UA are partial matches and support the `*` (matches any characters) and `?` (matches a single character) wildcards,
  e.g. `10.0.*` or `curl/*`.
- Both views support filtering by **time range**: the **Time** dropdown offers quick ranges such as "All time / Last 1 hour / Last 24 hours /
  Last 7 days / Last 30 days"; selecting "Custom" expands two date-time inputs so you can specify the exact start and end moments.
  When you pick a quick range, the current moment is fixed as the window boundary, so the range stays stable across paging or refresh and does not silently drift over time.
- **Click** any value directly in the table (for requests: user / token / model / status / client IP; for audit: actor / scope / action / target /
  IP / UA) to fill it into the corresponding filter.
- Text filters (the request status code, and the audit IP / User-Agent) are **debounced** as you type, only issuing a query a moment after you stop typing,
  so filtering-as-you-type is smoother and doesn't refresh on every keystroke. When any filter (including the time range) is active,
  a **Clear filters** button appears on the right of the filter bar to restore the unfiltered state in one click.

### Live log stream (SSE)

The request log supports **live refresh**: next to the **refresh button** in the page header there is a connect / disconnect button.
When connected, newly written request-log rows appear automatically at the top of the table via SSE (rows already displayed are skipped first — only newer ones are pushed).

- The live stream applies the **same filters** as the list (model / user / token / provider / status code / request status)
  and follows the same permission boundaries: members only see their own requests in real time.
- It is driven by a lightweight **poll** (once per second, an indexed `id`-based query, no joins, at most 100 rows per tick),
  and does not hook the gateway's hot path, so it has almost no impact on request throughput.
- The number of simultaneous live-log streams a single user may keep open is capped by the **Max simultaneous live-log streams per user**
  setting (`sse_max_connections_per_user`, default 2; `0` = unlimited), shared with health streams; exceeding it returns `429`.
  Mind this limit if you keep several browser tabs open for the same account.
- On a dropped connection (e.g. a timeout or a network blip) the stream stops and shows a notice — click connect again to resume.

Token exchanges for An OAuth provider's login/refresh and "fetch models from API" are counted in the **Requests** log too. They
are not model inference requests, so the model column shows a synthetic value: `<oauth-login>`,
`<oauth-refresh>`, `<oauth-device-login>`, `<oauth-device-token>`, `<fetch-provider-models>`. These records
usually have no Void-Token, so the token column reads `-`; an OAuth call that tried several egress routes
leaves one row per route.

Every request row has an **info** button (ℹ) that opens its regular details —
time, start / finish time, **request duration** (the whole wall clock from start to finish), **connect time**
(how long it took to establish the upstream connection: DNS + TCP + TLS; near 0 when a pooled connection was
reused), TTFT, request status (full text), the **full client IP**, caller, token, model, inbound style, stream
flag, total attempt count, User-Agent, plugin version, and any error — every table header is shown here in
**untruncated** form. Fields that belong to a specific attempt
(provider, key, proxy / node, upstream model and URL, status code, token usage, per-attempt duration)
are no longer part of the summary; they live in the **per-attempt** cards below, so the summary is never
misled by the last attempt's values.

### Per-attempt trail

Every request's detail lists the **whole failover chain** as a card per attempt, collapsed by default.
Collapsed shows the attempt number, upstream status, and provider · upstream model · key preview · attempt time;
expanding it reveals the attempt's detail — status and error, **connect time**, proxy / node, token usage,
outbound method / URL, and the network-call breakdown. **Request / response headers** and (for owner / co-owner
on a debug-enabled token) the request and response bodies are visible only in the admin-and-above **debug view**.
Credential values in request headers are always masked.

### Debug details (admin and above)

Each attempt's chain and its **redacted request / response headers** are always recorded. Admins
(admin / co-owner / owner) can open the full per-attempt view with the **debug** button (🐞) on any row
that made an upstream attempt. **Role-group admins and members do not see request headers** — they only
get the chain summary without headers or bodies.

How much a row keeps, and who may read it, is decided by **Log granularity** in
[Settings](/en/admin/settings) rather than being hard-coded:

- **Source → level**: a successful request, a debug-enabled token and a failed request each map to a
  retention level — `1` routing chain only, `2` request/response headers (secrets redacted), `3` request body
  + response body (SSE included), `4` response body only (no SSE) plus the error message. Defaults `1 / 3 / 4`.
- **Level → viewer**: each level maps to the least privileged viewer that may read it (`A` the user themself,
  `B` role-group admin, `C` admin, `D` owner / co-owner), default `A / C / D / C`.
- **Operator-side requests**: an OAuth provider's login/refresh and "fetch models from API" land in the same
  table under synthetic model names (`<oauth-login>`, `<oauth-refresh>`, `<fetch-provider-models>`), with `-`
  in the token column. They always keep redacted headers and response bodies (tokens, the authorization code
  and the PKCE verifier are replaced), and are read at their own tiers: by default an **admin** sees the rows
  and only an **owner / co-owner** sees their detail.

So the default behaviour is: a successful request keeps only the routing chain, a debug token records the
request and response bodies (SSE included), and a failed request records the non-SSE error body plus the
error message without the request body. Every body is truncated by the **body capture cap**.

The lower-left corner of the debug detail dialog has a button to download a redacted request JSON. The export
puts the whole chain into a single `attempts` array, removes API keys, access tokens and proxy URLs, and
omits request / response bodies for non-owner users.

This data counts as debug information: after the **debug log retention window** (`debug_log_retention_days`,
see [Settings](/en/admin/settings)) the request / response headers, bodies, per-attempt detail and proxy
addresses are stripped from the row, leaving only the chain summary.

## What members can see

- Your own request logs and usage.
- Not: other users' traffic, audit records, or request headers / bodies / responses. Request headers are
  visible only to **admin and above** (not role-group admins); request / response bodies only to
  **owner / co-owner**.

## Retention

Old logs may be cleaned up automatically according to the retention window configured by the owner (see [Settings](/en/admin/settings)).
If retention is set to `0`, logs are kept indefinitely.

The daily usage rollups that the heatmap relies on are **independent** of request log retention; they are cleaned up separately by the **heatmap data retention days**
(`heatmap_retention_days`), so the heatmap is preserved even if you tighten request log retention. This value defaults to 365 days and
is configurable, but may not be less than 365 days (`0` means keep forever).
