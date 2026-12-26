# Your API Keys (Void-Token)

To call the public `/v1` gateway API you need a **Void-Token** — a personal client credential that starts with `vs-`. Manage your tokens on the **My Tokens** page. (The built-in dashboard **Chat** page is the exception: it uses your dashboard session through browser-only `/api/me/chat/*` endpoints and needs no Void-Token.)

## Creating a token

1. Open **My Tokens** from the sidebar (Account section).
2. Click to create a new token and give it a name (for example `laptop`, `ci`).
3. Optional settings:
   - **Allowed models** — restrict this token to specific model IDs. Leave empty = all models you're authorized to call.
     Filter the platform catalog by name or ID and tick rows (grouped like the Models page; ticking adds, each chip
     can be removed individually), or add a glob such as `openrouter/*` or `gpt-*` in the **pattern rules** box.
     Typing a glob shows how many catalog models it matches right now, so you can confirm the syntax.
   - **RPM limit** — the maximum number of requests per minute (0 = unlimited).
   - **Daily quota** — the maximum number of requests per day (0 = unlimited).
   - **Expiration** — the token stops working after this date.
4. Copy the token **immediately** — the key is shown only **once**. If you lose it, rotate the token to get a new key.

> An empty allow-list (or a lone `*`) **lifts the restriction** — every model you can access is allowed. Clearing
> an existing restriction therefore asks for confirmation on save; canceling keeps your draft and submits nothing.
> A corrupted allow-list never widens access — a parse failure is treated as "deny".

## Managing tokens

- **Rotate** — generate a new key for the token (the old key stops working). Use this if a token may have leaked.
- **Rename** — change the token's name to make its source easy to identify in logs.
- **Enable / Disable** — temporarily cut off or restore a token without administrator involvement.
- **Delete** — the token is invalidated immediately; its name, ID, and creator are still shown in the logs.
- The table shows **Created** as well as last-used time, so you can tell a stale token from a fresh one.

Each token's allowed-model list is edited the same way on both this page and the admin **Tokens** page: a
searchable multi-select over the platform catalog with a selected count and per-item removal, plus a
**pattern rules** box for globs (`*` spans `/`, so `openrouter/*` covers `openrouter/stealth/x`). Typing a
glob previews how many catalog models it matches right now — that preview is a snapshot, so it may also
match models added later.

::: warning Keep it secret
A Void-Token grants gateway access as you. Treat it like a password: never commit it to source control or paste it into a shared chat. If it is exposed, rotate it immediately.
:::

## Using a token

Send the token as the API key / bearer to your client. See [Using the API](/en/guide/using-the-api) for complete examples. In short:

```bash
# OpenAI-style
export OPENAI_BASE_URL=https://voidswitch.siiway.org/v1
export OPENAI_API_KEY=vs-your-token

# Anthropic-style / Claude Code
export ANTHROPIC_BASE_URL=https://voidswitch.siiway.org
export ANTHROPIC_AUTH_TOKEN=vs-your-token
```

## Quotas and limits

If you exceed the token's RPM limit or daily quota, requests are rejected until the window resets. The model allowlist rejects calls to models not on the list.
What a call actually allows is the intersection of **your current model access** and the **token's allow-list** — a
restricted token can only reach what is on its list even if you personally could call more, and a token does not
widen just because you were granted more role groups.
A platform-wide **per-user call rate limit** may also apply (set by the owner), stacking on top of your token's own limits.
You can view your own usage on the [Logs & Usage](/en/guide/logs-usage) page.
