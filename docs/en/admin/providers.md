# Providers

A **provider** is an upstream LLM platform (OpenAI, Anthropic, DeepSeek, and many presets).
The **Providers** page is **staff-only**.

## Add a provider

1. Open **Providers** → **Add provider**.
2. Choose an **adapter type**. A preset fills in a sensible Base URL and default model list; a generic
   OpenAI-compatible catch-all is also available. See the [provider catalog](/en/admin/provider-catalog) for all built-in adapters and their support status.
3. Set the **name**, **Base URL**, and the **models** it serves (one per line; `*` matches anything).
   OpenAI-compatible base URLs usually include the version segment (e.g. `https://api.openai.com/v1`):
   the built-in models endpoint appends `/models` to it (giving `/v1/models`). Without the version
   segment the sync URL resolves to `…/models`; override it in **Sync URL** if needed.
4. Save, then load its [keys](/en/admin/keys).

::: tip OpenAI Responses API
For upstreams that use OpenAI's newer
[Responses API](https://developers.openai.com/api/reference/resources/responses)
(`POST /v1/responses`) instead of Chat Completions, choose the **`openai-resp`** adapter.
The gateway transparently converts inbound OpenAI-chat / Anthropic requests into the Responses format
(and converts replies back), so callers do not need to change anything.
:::

::: tip Grok (console.x.ai free models)
- The **`xai`** adapter talks to the official `api.x.ai` REST API. The key can be a standard API Key
  or an xAI **OAuth credential bundle** (containing `access_token` / `refresh_token`).
  When the bundle nears expiry, is missing an access token, or receives a 401, it automatically uses
  the `refresh_token` to exchange for a new access token at `https://auth.x.ai/oauth2/token`
  (the grok-cli client), and writes the rotated bundle back to the key. As a result, Grok accounts
  imported from sub2api that contain only a `refresh_token` also work directly on an `xai` provider.
- The **`grok`** adapter talks to the `console.x.ai` web backend (see
  [grok2api](https://github.com/jiujiu532/grok2api)); the key is an **SSO Token** —
  the value of the browser `sso` cookie after logging in to console.x.ai (with or without the `sso=`
  prefix). It reuses the Responses API conversion, so inbound OpenAI-chat / Anthropic requests likewise
  need no changes.

The exposed model names carry a reasoning-effort suffix, for example `grok-4.3-console` / `-low` / `-medium` /
`-high`, `grok-4.20-multi-agent-console` / `-low` / `-medium` / `-high` / `-xhigh`,
`grok-4.20-0309-console`, `grok-build-console`, and so on. The gateway automatically maps them to the real console model
and injects the reasoning effort and web search tool. If the upstream requires a `cf_clearance`, append it in
**Extra headers** as `Cookie: cf_clearance=...` (it is concatenated after the SSO cookie rather than
overwriting it). An expired SSO Token is recognized as an invalid key (401/403), and anonymous quota
exhaustion (429) triggers a rate-limit cooldown.
:::

## Fetch models from an API

While adding or editing a provider, **Fetch models from API** calls the upstream's model endpoint
directly and lists the returned model IDs for you to tick, so you do not have to type them by hand.

- **Method / Path** — defaults to `GET /models` (`/v1/models` for Anthropic-style providers, authenticated with `x-api-key`). `Path` may be relative (joined to the base URL's
  **directory** per URL rules, so `../models` climbs a level) or a full URL. Some upstreams serve
  models elsewhere (Cloudflare Workers AI uses `../models`); adjust as needed.
- **Credential** — paste a token, or use **Use an existing key** to pick one of the provider's saved
  [keys](/en/admin/keys) (the plaintext key is then never sent to the browser, and the request is
  pinned to that key's provider base URL).
- **Placeholders** — fill in every `{xxx}` in the base URL first; otherwise the request carries the
  unreplaced placeholder.
- Responses are parsed as `{"data":[…]}`, `{"models":[…]}`, `{"result":[…]}`, or a top-level array;
  entries may be strings or objects with `id`/`name`, and duplicate IDs are dropped.
- When the upstream advertises pagination (`has_more` cursor, `total_pages`, or
  `result_info.page` / `per_page`), the sync follows it page by page; a repeated
  page or running past the page limit is an error, never a silent truncation.
  Cloudflare Workers AI's `/ai/models/search` (`result_info.page` / `per_page`)
  therefore returns its whole catalog, not just the first page.

### When fetching fails

Failures are not flattened into a bare `request failed`; you get a diagnostic you can act on:

```
upstream returned 401
request: GET https://api.example.com/v1/models
status: 401 401 Unauthorized
headers:
  Content-Type: application/json
  Www-Authenticate: Bearer realm=api
body: {"error":{"message":"invalid api key"}}
```

The admin endpoint answers with the **upstream's own status code** (a `502` only when the gateway
never received a response, `504` on a timeout), so `401` means credentials, `403` permissions or
region, `429` rate limiting.

The diagnostic contains:

- **Request** — the method and URL actually sent (placeholders substituted), to verify path joining.
- **Status** — the upstream status code and status line.
- **Response headers** — listed one per line, sorted by name. The values of `Set-Cookie`,
  `Authorization`, `Proxy-Authorization`, `X-Api-Key`, and `Api-Key` are replaced with `<redacted>`.
- **Response body** — truncated past 2000 characters with a `…(truncated)` marker; if the upstream
  echoes back the token the gateway sent (some do in error text), it is replaced with `<redacted>`.
- **Reason** — unreachable upstream, request that cannot be built, invalid or hostless URL, a
  non-JSON response, and a JSON document with no `data`/`models`/`result` list (typically an HTML
  login page) are each named explicitly.

## Model catalog sync

Before upgrading, stop every old instance and back up PostgreSQL. Start one new instance to migrate, verify that revision 11 was applied, then check effective provider URLs, extra models, routes, aliases and key pools. Pay particular attention to proxy prefixes, version suffixes and `@cf/` IDs. Confirm that automatic sync is off for existing providers and that passthrough toggles and access rules are intact before starting other instances and restoring traffic. If verification fails, stay offline and restore the backup before restarting the old version.

Anthropic and Claude Code base URLs include the version, for example `https://api.anthropic.com/v1`. Catalog sync resolves `models` relative to that directory and `/v1/models` from the site root. The legacy manual fetch endpoint still joins paths to the directory. Keep credentials out of URLs; cross-origin discovery is anonymous.

Every provider has its own **model catalog**: a snapshot from syncing (discovery) merged with
hand-entered **extra models**. Discovery is metadata only — it does **not** register models, create
routes, grant access, or enable passthrough. Click the sync status badge or the **Manage models** button
in the table to open the panel.

- **Automatic sync** — new providers default on; providers that existed before the upgrade default off and
  can be batch-enabled from the table. An interval of `0` uses the system default (6 hours) and can be
  overridden per provider. Disabling the whole provider pauses the schedule but still allows manual
  refresh and selecting the old snapshot; turning off only automatic sync still allows manual refresh.
- **Sync URL / method / credential** — blank uses the provider's built-in models endpoint; a proxy
  directory (e.g. `https://example.com/proxy/v1`) joins `models` onto it. **Preview** shows the resolved
  real URL and warns when the configuration is ambiguous. Cross-origin sources (protocol/host/port
  change) are always **anonymous** and never inherit a key; a key is used only for same-origin sources.
- **Failure protection** — a failure or incomplete pagination never overwrites a valid snapshot; a
  previously non-empty catalog that becomes legitimately empty keeps the old snapshot and is flagged,
  requiring an explicit **Accept empty catalog**. Auth failures (401/403) are flagged and pause syncing;
  manual retry works after fixing the configuration or credential.
- **Status** — not synced / syncing / normal / failed / auth failed / sync off / needs attention (anomaly).
  Clicking the status opens the panel. A model referenced by a route or passthrough but absent from the
  current snapshot is marked **missing**; it cannot be converted straight from the snapshot (it is no
  longer there), so add that upstream id by hand on the **Extra models** tab to keep it. A discovered model
  still in the snapshot can be converted to an extra in one click, so it survives a later upstream removal.
- **Change history** — only real additions/removals and metadata before/after values are recorded (not
  order/time noise); failed syncs produce no entries.

### Model panel

The panel has four tabs:

- **Catalog** — the merged models with source (sync / extra), display name, context and reference count.
  Expand a row for description, limits, modalities, capabilities, first/last-seen times, and route /
  passthrough references (a reference is only a usage pointer, not "enabled").
- **Extra models** — manually maintained upstream model IDs and metadata that persist even when not
  discovered; add, edit, delete.
- **Change history** — the recent real changes.
- **Passthrough** — the provider passthrough whitelist. The independent **passthrough** master switch is
  kept; when off you can still edit and it is marked inactive, and the active count is shown before it is
  turned on. Each entry is edited as separate exposed / upstream / pool fields, keeping full upstream IDs
  like `@cf/meta/…`; an entry that cannot be parsed faithfully is kept verbatim and flagged, never
  silently truncated.

### Filtering, pinning, pagination and bulk

The provider table supports removable, dynamic **filters**: click **Add filter**, pick a field (name,
slug, base URL, type, added by, enabled state, sync state) and an operator; conditions combine with
**AND** and can be removed individually or cleared. The always-visible search box matches keywords across fields and keeps your query when filters are cleared.

- **Pin** — the row pin fixes a provider to the top; pinned and unpinned groups each sort, then paginate,
  counting toward the page size, with no repeats on later pages. Pins affect display order only, never
  routing. Stale pin IDs are cleaned up automatically.
- **Pagination** — the pager at the bottom switches 10/25/50/100 per page and shows the current range and
  page count; changing a filter returns to page one.
- **Cross-page bulk** — select with the row checkbox; the selection is kept across pages. Select **this
  page** first, then choose **all N matching**. A toolbar shows the count and offers **batch enable/disable**
  of automatic sync (the total is shown before acting).

## Key settings

- **Priority / weight** — lower priority takes precedence; weight distributes load among providers of
  equal priority.
- **Model mapping / routing** — remap inbound model IDs to upstream IDs, optionally pinned to a specific
  key **pool** (for example, routing a `-lkd` alias to "leaked" keys).
- **Key selection** — how a key is chosen per request: round-robin, random, failover, or a session-pinned
  mode. All modes fail over to the remaining keys.
- **Node group** — which [node group](/en/admin/proxies) this provider's upstream requests use; empty = the **default node group**.
- **Slug** — the provider's stable internal id. Upstream model IDs are applied as `slug/model` (this id is never advertised).
- **Rate-limit cooldown** — how long a 429'd key waits before being retried when the upstream sends no
  `Retry-After`.
- **Auto-retry on 200 OK + 0 tokens** — for flaky upstreams: a **200 response with zero tokens**
  (or a stream that ends before producing any real content) is treated as a transient fault and retried
  through the failover machinery (next key / route / provider); the empty reply is **never** delivered.
  Streamed responses are spooled until the first real content token before being forwarded, so an empty
  reply is retried in-flight on the same connection; normal generations stream live the moment content
  arrives. If every attempt is empty, the client gets an upstream error.
- **New API error detection** — for providers that reach model services through New API or a similar
  relay. The relay remains an ordinary provider; you do not, and cannot, configure a separate "origin
  provider," origin key, or origin route in VoidSwitch. The three modes are **Auto** (default), which
  enables detection only when the current response has a non-empty `X-New-Api-Version` header;
  **Enabled**, which enables it regardless of that header; and **Disabled**, which never enables it.
  Auto-detection is performed per response and does not remember earlier results or infer the service
  from request IDs, Server headers, or response bodies.
- **Repeat request after a protected error** — optional and off by default. After a protection policy
  matches, retry the same provider, upstream model, key, and request content once before moving to the
  next route-upstream candidate. This can cause **duplicate generation or duplicate billing**, so enable
  it only when that risk is acceptable. The repeat also consumes the provider-attempt budget.
- **Selective-ignore rules** — match specific HTTP statuses and/or error-body text in order and apply
  protected handling to the first matching rule. Rules work for every provider independently of New API
  mode. See the full matching semantics and examples below.
- **Extra headers** — custom authentication headers. These may contain secrets, so they are treated as
  sensitive and are owner-only in audit records.

## Relay error protection

When New API detection is active, VoidSwitch reads the non-empty string `error.type` from a structured
error response:

- `new_api_error` means the error belongs to the New API relay, so normal status-based handling remains
  in effect. For example, New API's own 401/403 can disable the relay key, 402 can mark it as out of
  balance, and 429 can put it into key rate-limit cooldown.
- Any other non-empty `error.type` means the error belongs to the origin model service. Origin
  **401, 402, 403, and 429** responses are protected: they do not disable the relay key, mark it as out
  of balance, put it into key cooldown, or increase its failure count. The failure still counts toward
  route-upstream health and can trigger upstream cooldown under the existing cooldown-status settings.
- A non-JSON body, a missing/blank/non-string `error.type`, or a malformed error object has unknown
  provenance and retains the adapter's normal handling. Other origin statuses also retain normal
  handling unless a selective-ignore rule matches.

This feature improves error attribution only. It does not automatically restore keys that were already
disabled or marked as out of balance; operators must inspect and restore those keys manually.

### Selective-ignore rules

Every rule needs a name and at least one condition:

- **Status codes** accept individual values and inclusive ranges, such as `400-403, 409, 451`.
- **Body substrings** may contain multiple values; any one can match (**OR**). Matching is a
  case-insensitive literal-text search, not a regular expression. For JSON responses, all nested string
  values are inspected (keys are not); for non-JSON responses, decoded text is inspected.
- When both status and body conditions are present, both must match (**AND**). Rules are checked in UI
  order, and the first enabled match wins; disabled rules are skipped. Body matching examines at most
  the first 64 KiB of aggregate UTF-8 text.

For example, a rule named `Temporary content screening` with statuses `400-403` and body substrings
`content policy` and `safety system` matches only when the status is from 400 through 403 and the body
contains either substring. To protect any status containing `upstream overloaded`, leave statuses empty
and enter only that body substring.

Custom rules take priority over New API provenance detection. A match leaves key state unchanged,
records a route-upstream failure, applies the existing cooldown policy, and moves directly to the next
route-upstream candidate—or first repeats the identical request once when **Repeat request after a
protected error** is enabled. A policy match alone never rotates to another key within the same
route-upstream candidate.

::: warning Streaming limitation
When a `stream=true` request receives a non-2xx error before SSE begins, the error body is still buffered,
so rule matching, protection, and failover can run. Once the upstream has returned HTTP 200 and the SSE
stream has begun, VoidSwitch does not inspect later in-stream errors and never retries after downstream
headers or any stream bytes have been committed.
:::

If protected failover exhausts every candidate, the client receives the **last upstream HTTP status and
body** (using the existing error-format conversion when protocols differ), rather than a generic 502
solely because the error was protected.

## Balance and health

Adapter providers that support balance queries show a **Balance** column and a "Refresh balance" action.
A background probe quickly retires empty-balance keys, and a rescan re-enables keys that have been topped up.

## Reveal lookup (owner-only)

The reveal entry point in the top-right of the Providers page lets you enter a key and find matches within
provider keys, Void-Token, or all scopes. When a provider key matches, it shows the owning provider, the
key's index, note, pool, and who added it. This operation is written to the audit records.

## Deletion

Deleting a provider (and all of its keys) is an **owner-only** operation.

::: tip Members cannot see this page
Providers are entirely hidden from members, and the provider/key APIs reject non-staff requests.
:::
