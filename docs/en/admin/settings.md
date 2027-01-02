# Settings

The **Settings** page contains operational thresholds and intervals that take effect at runtime — no redeploy required. **Admins can view** settings (read-only);
**editing** and the **"Clean up logs now"** action are **owner-only**.

Settings are rendered generically by type: booleans appear as toggles, numbers as spinners, and strings as input boxes. They are arranged in groups.

The **Personal settings** card at the top holds only what belongs to you, kept per account in this browser
and retained after signing out: the emergency login token, the **create / edit form style** (centred popup or
right-hand drawer) and **reset view preferences**. The **full-width page** switch in the account menu (bottom-left) is also stored per account in this browser: when on, page content is no longer limited to the centred 1400px column but spans the available width, and table columns stretch proportionally. The statistics over-time mode and the live-log row cap live on the pages they change (the
statistics "Over time" section and under the log table) instead of here.

## Groups

Under **Platform info → Documentation URL**, enter the HTTP or HTTPS root of the documentation site, including any deployment subpath. Clear and save to restore `https://voidswitch.siiway.page/`. The account menu, command palette and OpenCode guide on My Tokens use this address. English links append `/en/`. The URL is public; omit credentials, query strings and fragments.

- **Nodes & Routing** — the proxy-switching master toggle (`proxy_switching_enabled`): `true` = the node /
  node-group routing system is on; `false` = routing is off and every request goes through
  `static_proxy_url` (or the environment). Routing-related settings include `node_default_probe_url` (the probe
  URL used when a node group doesn't set its own — the only probe-URL setting), `node_probe_interval_seconds` (idle health-check interval), `node_rank_alpha/beta/gamma`
  (weights for dynamic node ordering), `node_rank_ewma_half_life_seconds` (decay half-life of a node's EWMA
  latency), and `max_proxy_failures` (failure threshold before a node is disabled).
- **Keys & Balance** — key failure limit, auto-disable for zero-balance keys, and balance probe/rescan cadence and rate.
- **Rate Limiting** — the default recovery window and the cap on any single cooldown.
- **Upstream routing** — upstream selection and ranking, score weights, the health sample threshold,
  keys tried per upstream, and cooldown status codes, duration/backoff, retry headers, and all-cooled
  behavior. Enter status codes as a comma-separated list and retry headers one per line.
- **Timeouts & Retries** — connection / request / stream-idle timeouts and two independent attempt
  budgets. `max_provider_attempts` is the **provider-attempt maximum**, including the initial request;
  entering another route-upstream candidate, changing keys, calling again after OAuth refresh, and an
  identical protected-error repeat each consume one attempt. A route's own **max upstream attempts**
  narrows it further when set; once the budget is exhausted the request fails instead of walking the
  remaining candidates. If the client has already disconnected the request context is canceled and
  retries stop immediately rather than firing doomed upstream calls. **Maximum network attempts per
  provider request** defaults to `3`, also including the initial attempt. It applies only to connection, DNS, TLS,
  proxy, or protocol failures before response headers and uses each available egress route at most once.
  Any HTTP status, including 5xx, ends network retry and moves to provider error handling. The actual
  count is the lesser of this setting and the number of unique available routes; a sole static/direct
  route is not called repeatedly just to reach the limit. This group also includes a **response timeout**
  (`response_timeout_seconds`): a hard wall-clock cap on the whole request (streaming
  included). When a request runs past it, the connection is **force-cut** and the log row is marked
  **Terminated** (已切断). Streaming previously had no total-duration bound — only the idle timeout — so a
  slow-trickling or leaked connection could stay "in progress" forever; this setting cuts such hung
  connections (`0` = disabled). At startup, any leftover "in progress" rows older than this window are also
  reconciled to **Terminated**.
- **Login & Session** — **Session duration** (`session_ttl_minutes`, minutes): how long a dashboard session
  JWT stays valid. `0` (empty) = **follow the `expires_in` Prism returns at login**; a value of at least
  **60** minutes is used as-is; when Prism sends none and nothing is configured, the server config's
  `session_ttl_minutes` is used. A non-zero value below 60 is rejected on save.
- **Log granularity** — three dropdown groups: which requests keep what, who may read each
  level, and the two tiers that govern operator-side rows. The first maps the three sources (a **successful request**, a **debug-enabled token**, a
  **failed request**) onto a retention level: `1` routing chain only, `2` request/response headers
  (secrets redacted), `3` request body + response body (SSE included), `4` response body only (no SSE)
  plus the error message. Defaults are `1 / 3 / 4`: a successful call keeps only the chain, a debug
  token keeps everything, a failure keeps the error response body. The second maps each level onto the
  least privileged viewer that may read it: `A` the user themself, `B` role-group admin, `C` admin,
  `D` owner / co-owner; defaults `A / C / D / C`. Together they decide what a row stores and who can
  read each group, instead of the old hard-coded behaviour.

  A third group covers **operator-side requests**: an OAuth provider's login, code exchange and token
  refresh, plus "fetch models from API". These are not client calls, so they appear in the Logs table
  under synthetic model names (`<oauth-login>`, `<oauth-refresh>`, `<oauth-device-login>`,
  `<oauth-device-token>`, `<fetch-provider-models>`) and their token column reads `-`. They always keep
  their request/response headers and body — `Authorization`, `access_token`, `refresh_token`,
  `id_token`, the authorization code and the PKCE verifier are all replaced with `<redacted>` — and the
  source → level mapping never applies to them. Instead two tiers decide who reads them: **who may see
  these rows** (default `C` admin) and **who may see their request/response detail** (default
  `D` owner / co-owner). A viewer below the first tier does not see the rows in the list, and opening one
  by id answers 404. They are excluded from the dashboard and Statistics request counts, success rates,
  tokens and latency. Past the **debug log retention window** they are stripped of their headers, bodies and
  egress address like any other row, leaving the chain summary.

  Requests from the built-in dashboard chat keep their actual model name and show `<dashboard-chat>` in `client_type` and the token column (`token_id` is `null`). Unlike the operator-side rows they are ordinary user requests: they count toward personal usage and follow role-group access and rate limits; each request is also linked server-side to its conversation, message and run (disabled capture or failures never invent links). Chat bodies are visible only to the conversation owner and owner / co-owner; admins and role-group admins never receive bodies or the link target.
- **Chat storage** — the site default per-user conversation limit (`chat_max_conversations`, default 1000, range 1–1000000), storage limit (`chat_max_bytes`, default 104857600 bytes = 100 MiB, range 1–1 TiB) and **Auto-cleanup oldest conversations on write** (`chat_auto_cleanup`, off by default). Count and storage are resolved separately from a personal override, the maximum value set by the user's role groups, then the site default; auto-cleanup is disabled if any role group explicitly disables it. When enabled, a write over the limit removes conversations oldest-first by last activity; **archived conversations count toward both limits and are cleaned up**, so archive is not a backup. The current conversation and active generations are protected, and the whole write rolls back if cleanup still cannot satisfy the limits. Changing a policy does not delete data immediately — it applies on the next write that would exceed a limit. Per-group and per-user overrides live under [Role groups](/en/admin/role-groups) and [Users](/en/admin/users).
- **Logs & Retention** — page size, the auto-cleanup toggle and interval, and the retention windows for request / audit / debug logs
  (`0` = keep forever). Owners can also **clean up now**. The **body capture cap**
  (`log_body_capture_max_bytes`, bytes, default 262144, `0` = uncapped) bounds the request body, response
  body and streamed SSE stored in a request log. After the debug log retention window
  (`debug_log_retention_days`) expires, the request/response headers, bodies, per-attempt detail and proxy
  addresses are stripped from the row (the chain summary without headers/bodies is kept). This group also
  contains **heatmap data retention days**
  (`heatmap_retention_days`): the retention window for the daily usage aggregates that the dashboard activity heatmap relies on, independent of request log retention.
  The default is 365 days; `0` means keep forever, and a non-zero value must not be less than 365 days (validated on save).
  Scheduled cleanup applies the same rules as **Clean now**: beyond the logs above it also drops upstream
  cooldowns whose backoff has expired and whose retry counter is zero (after 7 days), node health samples
  past `node_health_history_retention_days` (default 7), and daily aggregates and session spans past the
  heatmap retention.
- **OpenCode defaults** — the default model and small model published to the plugin.
- **Models & catalog** — the models.dev placeholder-metadata sync interval
  (`models_dev_sync_interval_minutes`, `0` = disabled), plus the global provider model-catalog auto-sync settings: default sync interval (`provider_catalog_sync_interval_seconds`), scheduler interval (`provider_catalog_sync_tick_seconds`), concurrency (`provider_catalog_sync_concurrency`) and the global retry count (`provider_catalog_sync_retries`, default `2`, applied to automatic syncs only; auth failures are not retried).
- **Platform info** — the documentation URL (`docs_url`), how many announcements to show on the dashboard before "View all"
  (`announcements_home_count`), and the **chat preset questions** (`chat_preset_questions`, one per line)
  shown in the chat page's empty state.
- **Rate Limiting** — mutating dashboard actions are throttled at a fixed rate: at most 30 requests
  within 20 seconds per user (hard-coded, not configurable). OpenAI / Anthropic gateway calls
  (`/v1/chat/completions`, `/v1/messages`) and the built-in dashboard chat (`/api/me/chat/completions`)
  are limited **per role group** — see
  [Role Groups](/en/admin/role-groups): default 30 requests per 30s, and the built-in moderator group
  defaults to 50 requests per 30s. Limits are still counted per user; a member of several groups passes
  while any of them still has budget.

## Notes

- Settings that only apply under certain conditions are hidden otherwise (for example, the static proxy URL only appears when **proxy switching / routing** is off, and the node-pool tuning settings only when the routing system is on).
- The **models.dev sync interval** (`models_dev_sync_interval_minutes`) controls how often exposed models'
  models.dev placeholder metadata is refreshed (default `1440` = daily).
- Changes take effect on save; background tasks pick up the new intervals on their next tick.
