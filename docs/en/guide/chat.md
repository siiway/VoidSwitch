# Chat test

The **Chat** page is a built-in playground for trying models directly from the dashboard. Once signed in to the dashboard you can use it without creating a separate Void-Token: the browser calls the session-authenticated, browser-only `/api/me/chat/models` and `/api/me/chat/completions` endpoints. The public `/v1` endpoints still require a Void-Token.

## How to use it

1. Open **Chat** from the sidebar (account section).
2. Select a model you are allowed to call.
3. Type a message and send it.

Responses stream back in real time. It's useful for:

- Checking whether a model is reachable and working;
- Comparing outputs from different models;
- Quick one-off prompts without configuring an SDK.

::: tip
The playground uses the same gateway as your API clients, so what you see here reflects real routing, failover, model availability, role-group access, and rate limits. Its requests appear in the request log with their actual model name, `<dashboard-chat>` in `client_type` and the token column, and a null `token_id`; they count toward your personal usage.

For automation or heavy usage, create a [Void-Token](/en/guide/api-keys) and call the public [API](/en/guide/using-the-api) (`/v1`) directly.
:::
