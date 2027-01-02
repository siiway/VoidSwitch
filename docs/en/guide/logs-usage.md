# Logs and usage

VoidSwitch records every request so you can see what happened and how much was used.

## Stats

The **Stats** page shows usage analytics. Members view **their own** traffic; staff view platform-wide totals broken down by user, token, model, and provider,
across day, week, month, and year windows.

Token usage uses the upstream total when available. Otherwise, VoidSwitch adds input and output tokens. Input includes cache reads and writes, counted once. If the upstream omits usage or the stream ends early, the recorded count may be zero or incomplete.

From top to bottom the page shows:

- **Summary** — total requests, successes / failures, tokens used, and the **success rate**.
- **Performance** — **average time-to-first-token (TTFT)**, **average latency**, and **average tokens per request**.
  TTFT is measured from when the gateway initiates the upstream request to when the first *real content token* arrives (streamed requests; control frames are ignored).
  Average latency uses the database-recorded `started_at → finished_at` span.
- **Request quality** — **streamed / non-streamed** request counts and the **status-code distribution** (how often each status code occurred).
- **Over time** — a time series of requests and tokens, with an extra **average TTFT** column per period.
- **By user / By token / By model / By provider** — usage rankings per dimension; click an entry to open the corresponding requests in the log browser.

The **Over time** section's heading carries a switch for how the chart follows the page's time range:
**Overview** (the default — a trailing overview that does not move with the range), **Follow · one series**
(one series at a granularity picked for the range) and **Follow · tabs** (the day / week / month / year
tabs, clipped to the range). The choice is kept for this browser.

The by-user / by-token / by-model / by-provider tables can be **sorted** by clicking a heading
(ascending → descending → the default token order), and each one has its own **rows per page** and pager;
the "show" selector still limits how many rows of that table take part. The page size is kept per table
for the current account in this browser and stays after signing out.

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

Filtering, sorting and paging all happen on the **server**: the whole matching set is filtered, then
sorted, and only then is a page cut from it — so moving to the next page never repeats or skips a row.
The filter bar starts with a single **Add filter** button:

- Each filter is one row, `[field] [operator] [value]`; the field, the operator and the candidate values
  are searchable, and a choice applies at once. Click an applied filter to edit it, use its × to remove
  just that one, and remove the last one to get back to the unfiltered table.
- Request logs can be filtered on **ID**, **time**, **user**, **token**, **model**, **provider**,
  **client IP**, **request status**, **status code**, **TTFT**, **duration**, **tokens** and
  **attempts**. Audit logs can be filtered on **ID**, **time**, **actor**, **scope**, **action**,
  **target type**, **IP**, **User-Agent** and **credential**. A field or operator outside that list is
  rejected with `400` rather than silently returning an unfiltered page.
- Conditions are combined with **and**. Text fields offer contains / does not contain / prefix / equals /
  does not equal / is in / is not in / is empty / is not empty; numbers offer comparisons and sets;
  times offer before / after / between; dropdown fields such as request status or actor accept a
  multi-select "is in / is not in".
- The user and token fields also match the **displayed name**, so typing a person's name finds the rows
  they produced.
- **Click** any value in the table (for requests: user / token / model / request status / status code /
  client IP; for audit: actor / scope / action / target / IP / UA) to add it as a filter.
- Click a **column heading** to order the list (ascending → descending → newest first, the default). The
  order and the filters are kept in the address bar, so a reload or a shared link comes back to the same
  rows. The ID is always the tie-breaker, which keeps paging stable.
- The **pager** underneath shows the current range and the total, jumps to a page and to the first / last
  page, and offers a **rows per page** choice. That choice is kept for the current account in this browser
  and stays after signing out; a viewer who never changed it keeps following the **logs page size** setting (`logs_page_size`).
- Text wildcard filters match the entire field. `*` matches any number of characters and `?` matches one, e.g. `192.168.*`. Optional fields also support empty and non-empty checks.
- Request and audit logs remember separate layouts for the current account in this browser, kept after signing out. Drag a header horizontally or focus it and press Alt + Left or Right to move it. Use **Display options** to hide or reset columns (on the Audit page it sits at the right of the toolbar). Dragging a divider shifts the following columns together. Drag a heading's right edge
  to resize it and double-click to restore the default.
- Any change of the filter set or the order starts again from the first page.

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
- While connected, **rows kept while streaming** appears under the table: how many of the newest rows the
  stream keeps in the browser before dropping the oldest. The value belongs to this browser (300 by
  default); a large one makes the table lag. Without the live stream the table pages normally and the
  value does not apply.

Token exchanges for An OAuth provider's login/refresh, "fetch models from API" and the **models.dev catalog
sync** are counted in the **Requests** log too. They
are not model inference requests, so the model column shows a synthetic value: `<oauth-login>`,
`<oauth-refresh>`, `<oauth-device-login>`, `<oauth-device-token>`, `<fetch-provider-models>`,
`<models-dev-sync>`. These records
usually have no Void-Token, so the token column reads `-`; an OAuth call that tried several egress routes
leaves one row per route.

Requests from the built-in **Chat** page (the browser-only `/api/me/chat/*` endpoints, no Void-Token) keep their actual **model** name in the log; their `client_type` and token column show `<dashboard-chat>`, and `token_id` is `null`. Unlike the operator-side rows above, they are ordinary user requests: they count toward the caller's personal usage (requests, token usage, statistics and heatmap) and follow the same role-group access and rate limits as `/v1` calls.

Chat requests are also linked server-side to their conversation, message and run; the log list and detail show that link and the **Open in chat** button only to the conversation owner and owner / co-owner — admins and role-group admins never see the link target or chat bodies. When the linked conversation or message has been deleted, the link shows as unavailable while the log keeps usage and metadata. An owner / co-owner opening another user's chat from a log is a read-only review and is audited.

Every request row has an **info** button (ℹ) that opens its regular details (any page can also open the global request detail card with the URL parameters `?request=<id>` / `?debug_request=<id>`) —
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
- **Operator-side requests**: an OAuth provider's login/refresh, "fetch models from API" and the models.dev
  catalog sync land in the same
  table under synthetic model names (`<oauth-login>`, `<oauth-refresh>`, `<fetch-provider-models>`,
  `<models-dev-sync>`), with `-`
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
