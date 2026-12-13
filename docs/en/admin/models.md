# Models (Admin)

The **Models** page is visible to everyone, but staff can manage it. See the
[user-facing models guide](/en/guide/models) for the reader's perspective.

## Exposed models

The **Models** page lists **exposed models** (e.g. `fast-coder`, `astr-chat`) — the **only** ids
users/clients ever see. Upstream model ids (e.g. `deepseek/deepseek-chat`) are never advertised.

Each exposed-model route contains ordered **upstream groups**. A group is a strict fallback stage:
VoidSwitch dynamically ranks and selects candidates by call success rate, time to first token, and
consecutive failures only within the current group. It moves to the next group only after every candidate
in the preceding group fails or is unavailable, so a healthier later group never bypasses it. Routes can
always choose the best upstream, balance among the best candidates in a group, or pin a conversation to
either choice. Weight only affects balancing and score ties within a group.

429, 529, configured 5xx responses, and network errors can cool an upstream down. Cooldowns are shared
platform-wide by provider, upstream model, and key pool, so every exposed model referencing that same
upstream avoids it. Retry-After/provider retry headers take precedence over route, provider, and global
fallback cooldowns. Key rate limiting and upstream cooldown are separate states.
The default **ignore cooldown** policy tries normal candidates first but retains cooled candidates as
last-resort fallbacks. This allows routing to continue when a higher-ranked normal candidate has no
eligible key or outbound node. If a restored cooled candidate only has rate-limited keys, those keys
are also eligible as the final fallback so the request does not fail before any upstream attempt.
A route's max-upstream-attempts budget counts only upstreams that actually send a request: a candidate
skipped because it has no eligible keys, its provider is disabled, or it has no outbound node does not
consume the budget, so one unusable lead candidate cannot fail the whole request early. Skipped
candidates are recorded in the request detail's attempt list for diagnosis.

The Models page receives a recent health summary with its normal catalog request and no longer keeps
an SSE connection open. The standalone **Health** page has been folded into **Models** and **Nodes**:
clicking a model card opens a detail dialog with each upstream candidate's health and cooldown, and the
Nodes page shows rank score and probe trend as table columns. Owners can still clear cooldowns from the
route page.

## Cards and detail

**Model group** filters by category. **Role group** matches any selected access group, while **Capabilities** requires all selected capabilities. Clear either selection at the bottom of its dropdown.

Each model card shows the brand icon (from the Simple Icons registry in `components/brand_icons.ts`,
rendered in monochrome `currentColor` so it adapts to the light/dark theme, falling back to the first
letter when no brand matches), the display name, `model_id`, provider name and description. The registry
covers major model vendors, cloud inference platforms, subscription tools and local runtimes, deduped via
aliases and safely falling back when missing.

The **detail dialog** shows the full description, a **regular / passthrough** marker,
capability/modality badges, context and output limits, input/output modalities, the brand, and the
**actual names** of the access role groups (or a "staff only" note when none are set). Staff also get
permission-scoped **route / edit / role groups / delete** actions, plus each upstream candidate's success
rate, TTFT, sample count and cooldown; members see only the model's own information and aggregated health.

## Creating models

Staff can click **Create model**. The form first asks for an **upstream model**: a single search box
searches every provider across name, slug and upstream model ID (case-insensitive, tokenized) and marks
disabled or stale candidates; or click **Skip, create manually** to type it in. Picking an upstream
prefills the model ID, display name and description (all editable), and the first upstream route is
created **atomically with the model only when the form is saved** — cancelling writes nothing. If the ID
is already taken, creation is rejected (a conflict) and the **draft is kept** with a prompt to change the
ID; an existing model or its route is never overwritten.

Leave the display name empty and a placeholder is auto-generated from the `model_id`. Creation exposes
the same metadata fields as editing, including brand, limits, capabilities, reasoning, and custom
OpenCode config; context, input/output limits, modalities, capabilities and OpenCode config sit in the
manual section with equal-width numeric inputs.

**models.dev autofill**: once the create (or edit) form has a candidate model ID, it searches
**models.dev** automatically once. Org prefixes and separators are normalised, version differences
(`v4`, `flash`/`pro`/`thinking`, …) are preserved, and results are stably ordered. Only an **unambiguous
exact match** fills still-blank name, description and limits; a fuzzy hit must be picked manually. What
you typed always wins, and a stale async response never overwrites the draft.

Groups group models (e.g. "Coding", "Writing"). The **Models** page supports
filtering by group; models without a group are **Ungrouped**. Provider passthrough
models appear under their **provider's name** as a virtual group and show their prefix in a
pill (for example, `codex/`). Use **Manage groups** at the top of the page to create or
delete groups: deleting an ordinary group keeps its models and moves them to **Ungrouped**;
deleting a provider group disables that provider's passthrough and clears its whitelist and
model metadata, while preserving the provider itself.

## Provider passthrough models

Passthrough models are served directly by their provider and bypass the routing system, so they
**have no Route button**. To delete one, click its **Delete** button: this removes the model from the
provider's passthrough list and cleans up any residual model metadata.

Passthrough models also support metadata editing and role-group access — both **Edit** and **Access**
buttons are available. Saving either creates an `ExposedModel` row lazily, and the passthrough entry
then participates in the same `/v1/models` rendering and access filtering as regular models. As a
result, a passthrough model without any configured role group is invisible to non-moderators (see
**Access control** below). The passthrough whitelist itself is configured in the **Providers** edit
dialog (the "Model passthrough" switch + "Passthrough models" list).

## Per-exposed-model metadata

For any exposed model, staff can set:

- **Display name** and **description**;
- The structured fields **limit_context / limit_input / limit_output / reasoning /
  capabilities (text/image/audio/tool) / modalities**;
- A custom **OpenCode config** (`opencode_config`, V1 shape);
- A custom **OpenCode V2 config** (`opencode_config_v2`, OpenCode 2.x shape);
- **Enable** — hide the model from `/v1/models` and the selector without deleting it;
- The **role groups** allowed to call it.

### Output cap and Claude upstreams

Anthropic upstreams (Claude Messages) require `max_tokens` on every request. When an OpenAI-format
client omits it, the gateway uses, in order:

1. the model's **limit_output** (max output tokens);
2. the default `8192`.

The **context window** (`limit_context`) is the shared input + output budget, so it cannot be sent as
`max_tokens`: upstreams reject a value above their output cap.

### models.dev integration

- Search **models.dev** on the Models page and **map** a model onto the exposed model (the create/edit
  form also searches it automatically once at the top);
- its data is used as **placeholder metadata** (anything you fill in overrides it);
- the sync interval is the `models_dev_sync_interval_minutes` setting (default `1440` = daily);
- endpoints: `/api/models/models-dev/search?q=`, `/api/models/models-dev/sync`.

### Downstream config precedence (OpenCode plugin)

Structured fields **>** custom `opencode_config` **>** models.dev placeholder **>** defaults.

The plugin has two generations, and `/v1/models` ships one block for each:

- `opencode` — the V1 shape (`capabilities.{text,image,audio,tool}`, top-level `reasoning`,
  `variants` as an object map) for `opencode-plugin-v1`;
- `opencode_v2` — the V2 shape (`capabilities.{input,output,tools,reasoning}`, `variants` as an
  array of `[{id, body}]`) for `opencode-plugin`. It is derived from the same structured fields
  using V2 rules, then deep-merged with `opencode_config_v2`.

The two are **not interchangeable**: writing a V1 shape into `opencode_config_v2` (or vice versa)
makes OpenCode treat the fields as invalid — and a V2 client **discards the whole provider block**
together with its cached model list. Only put V2 fields in `opencode_config_v2`; V1-only keys
(`options`, top-level `reasoning`, object-shaped `variants`) are dropped by the gateway before the block
is advertised. `modalities` is V1-only — the V2 block expresses media support through
`capabilities.input/output`.

An existing `opencode_config` is **not migrated automatically** to V2 clients: the V2 plugin only
projects a V1 block onto the V2 shape when the gateway serves no `opencode_v2` (an older gateway). If you
customised a V1 config for a model and want OpenCode 2 users to get it too, copy the relevant fields into
`opencode_config_v2`.

## Bulk edit / delete

Apply the same change to multiple models at once — description, enabled state, allowed role groups,
OpenCode config, capabilities, reasoning, limits, or category.
You can first filter by search, provider, availability status, or role group, then check **Select current
filter results**. After clearing the filter, the selected models stay selected; click **Clear selection** when
you need to start over.
For OpenCode config, the V1 (`opencode_config`) and V2 (`opencode_config_v2`) fields are ticked
separately, each with its own choice:

- **Merge** — deep-merge into each model's existing config (nested dicts merge, lists/scalars replace); or
- **Overwrite** — replace entirely.

With a selection you can also **Delete selected**: exposed models leave the catalog; passthrough models
are removed from their provider's whitelist (`POST /api/models/batch-delete`).

## Access control

- The built-in **moderator** group (owner/co-owner/admin) can always call all models.
- Other users need one of the [role groups](/en/admin/role-groups) listed on the model.
- Therefore, an empty allow-list means "moderator only".

Batch editing covers the same **role groups**: ticking it replaces each selected model's allow-list with
the ticked groups, and ticking none means "moderator only". As with the single-model editor, unknown
role-group ids are rejected rather than dropped silently.

## Sync from providers

Previously the Models page had a **Sync from providers** button (`POST /api/models/sync`)
that ingested the upstream models currently served by enabled providers and reshaped the
shared catalog. The button has been removed — use **Create model** to manually expose models.
(OpenCode's model-refresh command — `POST /v1/models/sync` — is open to **all members** and
aligns the plugin's list with the exposed models you **can currently call**; it never touches
the shared catalog.)

**Clean up unserved** removes metadata rows no longer served by any upstream model (staff-only).
Passthrough models are **never** removed by this cleanup: the provider forwards them directly, so an
empty local route is normal.

## Hidden models

Unchecking **Available** hides a model (staff see an "Unavailable (hidden)" badge). Members never see hidden
models — not on the Models page, in `/v1/models`, or in the OpenCode selector.
