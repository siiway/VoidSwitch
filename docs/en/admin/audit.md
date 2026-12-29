# Audit & Secrets

Every administrative action is recorded in the **audit records**, viewable in the **Audit** tab under the **Logs** page (**staff**).

## What is recorded

Each record contains:

- **Actor** — a stable `name#id` label plus the raw subject;
- **Action** — a `resource.verb` string (for example `provider.update`,
  `announcement.update`, `key.reveal`);
- **Scope** — `admin` (admin interface), `self` (a user acting on their own resources), or `system` (background tasks);
- **Target**, **details** (non-secret context), IP, and User Agent;
- **Credential** — when the action came from a [Platform API Key](/en/admin/platform-api-keys), the key's
  fingerprint (`vsapi-ab12cd…wxyz`) plus the protocol (`rest` / `mcp`); empty for a browser session.

Sign-ins are recorded too, and the method is distinguished: an interactive Prism login (`auth.login`) versus a **login-token** sign-in (`auth.token_login`, whose detail carries `method: login_token` and the token fingerprint). So when someone enters the dashboard with an emergency login token, the audit trail makes that explicit.

Use the filters (action, scope, actor, target type, IP / User-Agent, credential, and **time range**) and search to narrow down records,
and use "Jump to ID" to locate a specific record. The time range supports quick intervals like the last 1 hour / 24 hours / 7 days / 30 days,
or a custom exact start and end time.

Void-Tokens in request logs are shown as `name#id`, with the creator in small text below; even if the token is later deleted,
this identifying information is retained so the source of the call can be traced.

## Secrets (owner only)

Some actions carry **sensitive context** that must never appear in plaintext records — for example:

- the plaintext of added or removed keys/tokens;
- confidential provider authentication headers;
- **the before and after contents of an edited announcement**.

This information is **stored encrypted at rest** and marked with a "sensitive" indicator.
An owner (or co-owner) can **reveal** one after a secondary confirmation — the reveal action is itself audited,
so there is always a record of who viewed what.

## Chat and review auditing

Platform actions taken from chat are audited too, with `via=chat` in the detail, recording the real user, conversation, message, model, tool call (only a hash of the call identifier), scope, authorisation basis (`summary` / `pregrant` / `once` / `grant`) and result status.

- **Tool calls** — `chat.tool.requested`, `approved`, `denied`, `success`, `dispatched`, `failed`, `unknown`, `expired`, `cancelled`, `revoked`; raw message content, full tool arguments and credentials are never recorded.
- **Grant changes** — `chat.grants.replace`, with the conversation's replacement scope list.
- **Storage policy** — `chat.policy.update` (user / role group overrides) and `chat.storage.auto_cleanup` (conversations deleted and bytes released by auto-cleanup).
- **MCP catalog** — `chat.mcp.catalog.create` / `update` / `delete`.
- **Cross-user review** — `chat.review` (conversation / message review) and `request_log.review` (opening chat from a request log); only the viewer, target user, related IDs and result are recorded, never bodies.
- **Denied sends** — `chat.run.denied`, with the denied model-access or rate-limit status.

Actions taken through a Platform API Key are still tagged `rest` / `mcp`, but Platform API keys cannot reach chat conversations, approvals or grant endpoints.

## Retention

Audit records are cleaned up according to the **audit log retention** window in [Settings](/en/admin/settings)
(`0` = keep forever). Owners can also trigger an immediate cleanup.
