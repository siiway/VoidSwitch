# Platform API Keys

Owners and co-owners can click the eye icon beside Create and enter a full key in **Reveal key** to see its name, ID, owner and status. **All** also includes platform API keys. Results never display the full key.

A **Platform API Key** (`vsapi-…`) is an automation credential reserved for staff
(owner / co-owner / admin). One key drives both surfaces:

| Surface | Address | Purpose |
| --- | --- | --- |
| REST | `/api/v1/**` | HTTP endpoints that mirror the MCP tools one-for-one |
| MCP | `/api/v1/mcp` | MCP Streamable HTTP, for AI agents |

It is fully separate from a [Void-Token](/en/admin/tokens): a Void-Token can only
call the gateway (`/v1`), a Platform API Key can only call the management surface.
Neither works on the other.

## Creating one and choosing scopes

Dashboard → **Platform API Keys** → **Create API key**. The secret is shown once,
together with connect snippets you can copy.

Each key carries a set of **scopes**, written `category.action` (e.g. `model.edit`):

| Scope form | Meaning |
| --- | --- |
| `read` | Read-only actions except explicit-only ones |
| `model.*` | A whole category, except explicit-only actions |
| `model.edit` | A single action |
| `provider-key:acme.*` | Upstream key management for provider slug `acme` (owner-granted only) |

Actions are named `category.verb` and cover models (`model.*`), model categories
(`category.*`), providers (`provider.list/get/edit/update/delete`), provider keys
(`provider-key.*`), provider catalog (`provider-catalog.*`), nodes (`node.*`), node groups (`node-group.*`), users
(`user.*`), role groups (`role-group.*`), the platform API keys themselves
(`api-key.*`), request logs (`request-log.*`), audit records (`audit-log.*`),
announcements (`announcement.*`), stats (`stats.get`) and settings (`setting.*`).

`*.edit` **creates**, `*.update` **modifies an existing object** — they are
separate scopes. Nothing but `provider.edit` can only create providers; it cannot
change one that already exists.

### Explicit-only actions

Some actions must be granted **explicitly**: the key must name the action itself. `*`, `read` and category wildcards (`model.*`, `provider-catalog.*`, …) do not cover them, and wildcard expansion / the scope picker leave them out unless the exact scope is selected.

REST and MCP expose each action once: paths in the table are relative to `/api/v1`, and the MCP tool is `vs_` plus the scope with dots turned into underscores (e.g. `model.create` → `vs_model_create`).

| Scope | REST | Purpose |
| --- | --- | --- |
| `model.create` | `POST /models` | Create an exposed model, with an optional initial route |
| `model.batch-delete` | `POST /models/batch-delete` | Delete several exposed models at once |
| `model.clean` | `POST /models/clean` | Delete exposed models that no longer have a usable route |
| `model.passthrough.delete` | `DELETE /models/passthrough/:slug/*exposed` | Remove a model id from one provider's passthrough whitelist |
| `model.provider-group.delete` | `DELETE /model-provider-groups/:slug` | Disable a provider's passthrough namespace and remove its model rows |
| `model.models-dev.search` | `GET /models-dev/search` | Search the synced models.dev catalogue |
| `model.models-dev.sync` | `POST /models-dev/sync` | Sync the models.dev catalogue |
| `category.update` | `PATCH /model-categories/:id` | Update a model category |
| `category.delete` | `DELETE /model-categories/:id` | Delete a model category |
| `provider-catalog.types` | `GET /providers/catalog/types` | List built-in provider adapter types |
| `provider-catalog.get` | `GET /providers/:id/catalog` | Read a provider's merged catalog, sync settings and status |
| `provider-catalog.changes` | `GET /providers/:id/catalog/changes` | Read recent changes recorded for a provider's catalog |
| `provider-catalog.preview` | `GET /providers/:id/catalog/preview` | Preview the URL a provider catalog sync would request |
| `provider-catalog.update` | `PATCH /providers/:id/catalog/settings` | Update a provider's catalog sync settings |
| `provider-catalog.sync` | `POST /providers/:id/catalog/sync` | Trigger an immediate catalog sync for a provider |
| `provider-catalog.extra.create` | `POST /providers/:id/catalog/extra` | Add an extra model to a provider's catalog |
| `provider-catalog.extra.update` | `PATCH /providers/:id/catalog/extra/*model_id` | Update an extra model in a provider's catalog |
| `provider-catalog.extra.delete` | `DELETE /providers/:id/catalog/extra/*model_id` | Delete an extra model from a provider's catalog |
| `provider-catalog.convert` | `POST /providers/:id/catalog/convert` | Convert discovered catalog models into extra models |
| `provider-catalog.accept-empty` | `POST /providers/:id/catalog/accept-empty` | Accept an empty upstream catalog for a provider |
| `provider-catalog.follow-upstream` | `POST /providers/:id/catalog/follow-upstream` | Remove overlapping extra models so a provider follows its upstream catalog |
| `provider-catalog.batch-enable` | `POST /providers/catalog/batch-enable` | Enable or disable catalog sync for several providers |
| `role-group.update` | `PATCH /role-groups/:id` | Update a role group (owner-only as well) |
| `role-group.stats` | `GET /role-groups/stats` | Read traffic statistics for role groups |
| `announcement.update` | `PATCH /announcements/:id` | Update an announcement |
| `node-group.list` | `GET /node-groups` | List node groups |
| `node-group.members.update` | `PUT /node-groups/:id/members` | Update a node group's members |

**A key's permission is its scopes intersected with what its owner's current role
may grant.** In practice:

- The picker only offers what your role may grant (provider key management and
  provider deletion are owner-only).
- If your role is demoted, scopes beyond the new role stop working immediately —
  no key edit needed.
- Losing staff access disables every key you hold ("disabled — staff access lost").
  **Regaining staff access does not re-enable them**; you must do it yourself.

## Permission boundaries

**Nothing reveals a stored secret.** There is no `*.reveal` action: upstream key
plaintext, audit sensitive payloads and Void-Token secrets are unreachable through
a Platform API Key. The upstream key list omits `key_preview` as well — in the
dashboard that field is the first and last four characters of the credential. A
request log's detailed trail is returned in the redacted staff projection, never
with bodies.

**Staff only.** A non-staff caller is refused (403) even if the key row is still
enabled.

**Some actions stay owner-only and cannot be granted.** These already sit behind
`RequireOwner` in the dashboard, and a Platform API Key keeps that gate: an admin
can neither write them into a key nor reach them through a `*` wildcard.

| Action | Why |
| --- | --- |
| `user.edit` | Changes roles / enabled state (prevents self-escalation) |
| `setting.edit` | Changes global settings |
| `provider.delete` | Deletes a provider |
| `node.delete` | Deletes an egress node |
| `role-group.edit` / `.update` / `.delete` / `.member.remove` | Role group writes |
| `model.route.clear-cooldown` | Clears an upstream cooldown |
| `provider-key:<slug>.*` | Manages one provider's upstream keys |

An admin's `*` and a category wildcard (`model.*`) both **expand to the concrete
actions the current role may still perform**, so neither can carry an owner-only
entry above; `*` also does not collapse to nothing after a demotion.

`api-key.*` reaches **only the caller's own keys** — another staff member's
credential can neither be read nor modified.

**Not offered:** cross-user key management (the dashboard's owner-only **Show everyone's API keys** controls have no Platform API actions), plaintext secret reveal, sign-in / login and session management, and the browser-only built-in chat (`/api/me/chat/models`, `/api/me/chat/completions`), which runs on the dashboard session and is not a Platform API scope.

**Chat endpoints are not exposed to external Platform API clients.** Conversations, messages, personas, skills, the MCP catalog and credentials, grants, approvals, usage and policies (the non-model endpoints under `/api/me/chat/*`) all require the browser session; Platform API keys have no scope for them and calls are refused. Platform actions the chat AI may take are selected from a server-side tool catalog and re-checked against the current role and conversation grants; they never borrow a key's scopes. Request-log chat links (conversation / message / run IDs and **Open in chat**) are returned only to the conversation owner and owner / co-owner — Platform API clients never see these fields or chat bodies.

## Managing other users' keys (owners only)

The page's **Show everyone's API keys** toggle is off by default. Turned on (owner / co-owner only), it lists
every user's keys, adds **User** and **Created** columns, and lets you filter by user, status, scope and expiry.
The create entry always mints a key for **yourself** — there is no way to create one on someone's behalf.

An owner/co-owner can act on **another user's** key to: view its metadata, rename it, **add or remove scopes**,
shorten or extend (or remove) its expiry, disable it, or delete it. They **cannot** create one for someone else,
read its plaintext, **re-enable** it, or rotate it — those stay with the key's owner.

The cap matters: when editing someone else's scopes, the limit is the **target user's current role**, not the
operator's. So an owner cannot stuff an owner-only scope into an admin's key, and a demoted admin cannot be
granted more than their new role allows. The picker is filtered the same way; any stored scope that exceeds the
target's role is shown separately as **no longer in effect**, individually removable, and left intact if you do
not touch scopes. The status column always distinguishes **granted** (stored) scopes from those still **in effect**.

The API distinguishes **an omitted `expires_at`** from **an explicit clear**: renaming a key never drops its
existing expiry, and only an explicit `null` removes it. Every change is audited with the operator, target user,
key ID, and the before/after scopes and expiry — never the plaintext.

The dashboard shows the **stored** scopes; after a demotion the `in effect` count
shrinks, and that effective set is what `/api/v1`, MCP and `/whoami` enforce.

## Calling it

### MCP client

Only the conversation owner can fork, regenerate or delete messages in the dashboard. These actions are unavailable through MCP and REST.

```json
{
  "mcpServers": {
    "voidswitch": {
      "type": "http",
      "url": "https://voidswitch.example.com/api/v1/mcp",
      "headers": { "Authorization": "Bearer vsapi-…" }
    }
  }
}
```

`tools/list` returns exactly the tools the key's scopes cover; tool names are
`vs_` plus the scope with dots turned into underscores (`model.edit` →
`vs_model_edit`). A tool outside the scopes is not listed at all.

A result carries the same payload on two channels: `content` holds the handler's
JSON text verbatim, and `structuredContent` holds it as an object. MCP types
`structuredContent` as an object, so list tools (`vs_model_list`,
`vs_node_list`, …) wrap theirs as `{"items": [...]}` and single-value tools as
`{"result": …}`. Clients that parse `content` are unaffected.

`vs_model_delete` matches the Models page: an id may be a model card, a provider
passthrough whitelist entry, or both, and both are removed together. A pure
passthrough id can be deleted directly without creating metadata first.

### REST

```bash
curl -s https://voidswitch.example.com/api/v1/whoami \
  -H "Authorization: Bearer vsapi-…"

curl -s https://voidswitch.example.com/api/v1/models \
  -H "Authorization: Bearer vsapi-…"
```

`/whoami` returns the owner, role, effective scopes and the actions the key may
call — the cheapest way to check a key before issuing real requests.

Every model in `/api/v1/models` (and in `vs_model_list` / `vs_model_get`) carries a
`passthrough` field: `true` means the model is served straight through a
provider's passthrough whitelist and has no route of its own. It has the same
meaning as the `provider` field and the two are always kept equal;
`provider_name` / `provider_slug` name the provider that serves it. The gateway's
`/v1/models` keeps the standard OpenAI shape and carries none of these fields.

### Python SDK

A client ships in the repository (`sdk/python`):

```python
from voidswitch import Client

vs = Client("https://voidswitch.example.com", api_key="vsapi-…")
for model in vs.models.list():
    print(model["model_id"], model["enabled"])
```

## Two levels of log reading

`request-log.get` returns one request row's projection (identity, status, latency,
token counts); `request-log.get-debug` adds the routing and failover trail. Bodies
inside that trail stay owner-only; other roles receive the redacted projection.

## Rate limit

The platform API is rate-limited **per key**, 20 seconds / 30 requests by
default. Both values are configurable in the **Platform API** group of
[Settings](/en/admin/settings) (`0` = unlimited). Exceeding it returns `429`.

## Audit

Actions taken through a Platform API Key are audited like any other, and the row
additionally records:

- **Credential** — the key's fingerprint (`vsapi-ab12cd…wxyz`);
- `via` in the detail — `rest` or `mcp`.

So "who, with which key, over which protocol, did what" is answerable from a
single row.
