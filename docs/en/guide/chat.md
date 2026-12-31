# Chat

The **Chat** page is the built-in conversation entry in the dashboard. It uses your browser session against the browser-only `/api/me/chat/*` endpoints, so no Void-Token is needed; the public `/v1` endpoints still require a Void-Token.

Conversations are stored on the server and isolated per account. Chat requests still use the same gateway as API clients, so routing, failover, model availability, role-group access and rate limits all apply.

## Basic use

1. Open **Chat** from the sidebar (account section).
2. Select a model you are allowed to call.
3. Type a message and send it. Responses stream in real time, and you can stop generation at any time.

Once the server accepts your message, generation continues if you refresh, switch conversations or close the page. Reopen the conversation to see progress. Background generation still counts toward your usage. To cancel it, select **Stop** in that conversation. Only one response can run at a time in each conversation.

Leaving the page never approves a tool request. Return before the approval expires to respond. An upstream failure, timeout or service restart can interrupt generation. Saved partial responses remain in the conversation history.

Open **Conversations** to switch conversations or check usage in the right drawer. On mobile, **Conversations**, **New chat** and **More chat actions** are in the top bar. The model selector is at the bottom left of the composer. Use **More chat actions** to adjust generation settings, manage chat resources, review permissions and approvals, or refresh the model list.

::: tip
Chat requests keep their actual model name in the request log, show `<dashboard-chat>` in `client_type` and the token column, and use a null `token_id`; they count toward your personal usage. They follow the same role-group access and rate-limit rules as `/v1` calls.

For automation or heavy usage, create a [Void-Token](/en/guide/api-keys) and call the public [API](/en/guide/using-the-api) (`/v1`) directly.
:::

## Message actions

Use the buttons below a message to copy plain text or the original Markdown. In your own active conversations you can also:

- **Fork**: copy history through the selected message into a new conversation. The branch uses the current model and persona revision and counts toward both quotas. Set grants separately on the branch.
- **Regenerate**: create a branch before the original answer and resend the question there. The original answer and subsequent messages stay intact. The new request counts toward usage and may request tool approvals again.
- **Delete**: confirm to remove the selected message. Later messages and existing billing records remain. Deleting the question prevents regenerating its answer.

These actions are only available in the dashboard. External Platform API and MCP clients cannot invoke them.

## Conversations and archiving

The conversation drawer opens on the right and shows active conversations by default. The archive icon archives a conversation immediately. Select **Archive** at the bottom of the drawer, open a conversation and select **Restore** in place of the message composer.

- **Archive**: the conversation becomes read-only; you cannot send or change settings until it is restored. Restoring re-checks the currently effective model, tools and permissions, and does not restore old one-off approvals.
- **Delete**: permanently removes the conversation and its messages. Request logs, usage and audit records are not deleted; log links to a deleted conversation show as unavailable.
- **Archive is not a backup**: archived conversations keep their history and settings and still count toward conversation count and storage. When auto-cleanup is enabled, archived conversations are cleaned up like active ones.

Archiving, deleting and an active generation are mutually exclusive; pending tool calls expire when a conversation is archived, deleted or a grant is revoked.

## Storage quotas and auto-cleanup

Each user defaults to at most **1000 conversations** and **100 MiB** of storage. Owners can adjust the site defaults under **Chat storage** in [Settings](/en/admin/settings); staff can view effective values and usage and set overrides for a user or role group on the [Users](/en/admin/users) and [Role Groups](/en/admin/role-groups) pages (admins cannot change an owner / co-owner user's override).

Conversation count and storage are resolved separately:

1. an explicit personal override wins;
2. otherwise the maximum value set by any of the user's role groups applies;
3. otherwise the site default is used.

Auto-cleanup follows the same order, except that any role group that explicitly disables it wins. Auto-cleanup is **off by default**; when neither the site, a role group nor the user explicitly enables it, no conversations are deleted.

When a limit is exceeded:

- the page shows the over-limit state and cleanup candidates; **changing a policy does not delete data immediately** — cleanup runs on the next write that would exceed the limit;
- with auto-cleanup off, the next write is rejected and asks you to free space or delete conversations;
- with auto-cleanup on, conversations are removed oldest-first by last activity before the write (including archived conversations), while the current conversation and any active generation are protected;
- if cleanup still cannot satisfy the limits, the whole write rolls back with a clear error instead of cleaning up only part of the data.

Storage is billed in UTF-8 bytes of persisted user content, including conversation titles, messages, tool records, and user-owned personas, skills and credentials; platform request logs, audit records and database indexes are managed separately. Referenced public resources are not billed again.

## Personas, skills and MCP tools

The **Chat resources** panel manages the configuration used by the current conversation, split into Personas, Skills and MCP tabs; owners also see an **MCP catalog** tab.

### Personas

- Multiple personas can be stored. Every save creates a new revision, and older conversations keep referencing the revision they were bound to instead of being rewritten when a persona is edited.
- Switching a persona applies its prompt and selected skills / MCP tools to subsequent messages.
- A persona only stores a prompt and references to skills and MCP services; it grants no extra permissions, and tool declarations only narrow what the model may choose.

### Skills

- Every skill must contain `SKILL.md`; optional reference files live under `references/` and only `.md` and `.txt` text files are accepted.
- Scripts and executable content are never run; out-of-bounds paths, links and executable content are rejected.
- Skill content is provided to the model as untrusted reference data; it cannot grant permissions or replace user confirmation.

### Remote MCP tools

- Third-party MCP services must first be added to the **MCP catalog** by an owner. Only HTTPS Streamable HTTP (`http`) and SSE transports are supported; redirects and private addresses are rejected.
- Catalog services can be opened per role group: no role group means available to all users; an explicit group scope with no groups selected means available to nobody; a disabled service is always unavailable. Leaving a role group or disabling a service invalidates existing bindings immediately.
- A user's MCP credential is write-only, stored encrypted and bound to the service; changing the service URL or transport clears every user credential for that service.
- Remote MCP tool calls **require approval every time** and cannot be skipped with a conversation pre-grant; tool results are treated as untrusted data.

## Permissions and approvals

By default, AI can only read the minimal information needed in the conversation and cannot perform other platform actions. The **Permissions & approvals** panel controls which actions AI may take on your behalf in this conversation.

The only capability exempt from approval is the **self-summary**: your own usage, available models, token status and request metadata. Other platform actions are off by default — they are the same actions the Platform API and MCP expose (models, providers, provider catalog, nodes, users, request logs, audit, settings, …, filtered by the current user's role; upstream key management stays on the Platform API) — and you can:

- pre-grant an action for this conversation, after which it runs without asking in this conversation; or
- let the model request it when needed, and use the pending approval card to review the action, resource, reason, arguments, impact and expiry before choosing **Approve once**, **Grant for conversation** or **Deny**.

These rules always apply:

- An action the current user cannot perform is neither requestable nor listed as grantable.
- **High-impact actions always require individual approval even when a pre-grant exists** and cannot be granted for the conversation; currently this covers reading another conversation's history, disabling one of your own tokens, and every remote MCP tool call.
- An approval is bound to the current user, conversation, call ID, normalized argument digest and expiry, and can be consumed only once; changed arguments require a new request.
- Denial, expiry, demotion, archiving, deletion or grant revocation never triggers an automatic retry.
- A conversation's pre-grant list can only be changed after the active generation finishes.

External Platform API keys cannot perform chat approvals on a user's behalf and cannot access chat conversations, history or grant endpoints.

## Logs, review and audit

Every upstream request made by chat is written to the request log and linked server-side to the conversation, message and run; disabled capture, interrupted streams, upstream failures and retries never invent links or charges.

**Only the conversation owner, site owners and co-owners can view complete chat history.** Admins and role-group admins may see request metadata, but cannot read another user's chat bodies through log bodies, exports or direct links.

- Owners / co-owners can open **Review chat** from the [Users](/en/admin/users) page to read a user's active or archived conversations in read-only mode. The review view disables sending, editing, grants and credential export.
- Cross-user chat viewing writes a `chat.review` audit event (or `request_log.review` when entered from a request log) with the viewer, target user, conversation/message/run/log IDs and result; message bodies, prompts and credentials never enter the audit trail.
- Chat request/response bodies follow the same boundary: only the conversation owner and owner / co-owner may see them, and Platform API clients never receive them.
- After a conversation is deleted, request logs keep the necessary usage and metadata, but the linked target is shown as unavailable.
- The request log list and detail offer **Open in chat** (hidden once the link is unavailable); owners / co-owners can jump from a log into the read-only review for that user and land on the message.

Chat tool calls, grant changes, storage policy updates and auto-cleanup are also written to the [audit log](/en/admin/audit) with `via=chat`, without raw message content, credentials or full arguments; tool calls keep only a redacted summary and a hash of the call identifier.

## Current limitations

- Skill scripts and executable files are not run;
- full-text search and backfilling old in-memory chat history are not provided;
- external Platform API keys remain staff-only, cannot call `/api/me/chat/*`, and have no chat-related scopes.
