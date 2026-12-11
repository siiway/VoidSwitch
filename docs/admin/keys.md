# 上游密钥

每个供应商都有一个网关轮换使用的**上游 API 密钥**池。
从供应商的**密钥**页面管理它们（**仅限管理人员**）。

## 添加密钥

1. 打开**供应商** → 选择一个供应商 → 其**密钥**。
2. 粘贴一个或多个密钥，**每行一个**。在 `#` 后添加内联备注
   （例如 `sk-abc… # alice`）。
3. 可选地为该批次标记一个**池**（由模型路由使用）和**权重**。

## 管理密钥

- **状态** — 活跃、无效、余额不足、被限流或已禁用。
  网关会根据上游响应自动更新这些状态。
- **启用 / 禁用**、**编辑**备注/池/权重，或**替换**密钥。
- **拖拽排序**以设置"故障转移"和固定密钥选择模式使用的顺序。
- **刷新余额** — 适用于支持此功能的供应商。
- **刷新令牌** — 适用于支持 refresh token 的供应商（Claude Code、xAI）。
  每个密钥行提供一个刷新按钮，点击后立即用其 refresh token 换取新的 access token，
  轮换并重新加密凭证包，同时把密钥重新置为**活跃**（清除失败计数与禁用原因）。
  该操作会同时记录在[请求日志](/guide/logs-usage)和[审计记录](/admin/audit)中，并带上执行用户信息。
- **清理** — 批量删除失效密钥（`invalid` 或 `insufficient_balance`），
  可选为空余额密钥设置最小存活时间过滤。

## Claude Code 订阅密钥

对于 `claude-code` 供应商，你可以通过**订阅 OAuth** 添加密钥：启动登录、授权，
然后将回调码粘贴回来。VoidSwitch 将生成的凭证包存储为密钥并自动刷新。

## OpenAI Codex 订阅密钥

`codex` 供应商支持两种 ChatGPT 订阅登录方式：

- **浏览器登录**：授权后浏览器会跳转到 `http://localhost:1455/auth/callback`；页面无法加载是正常的，
  请复制地址栏中的完整 URL 并粘贴回密钥页。
- **设备代码登录**：在打开的 OpenAI 页面输入短代码并批准，然后回到密钥页点击“检查授权”。

两种方式都会保存可自动刷新的 OAuth 凭证。

`codex` 供应商的上游只支持流式 Responses 请求。以 `codex` 类型供应商为上游的模型收到**非流式**请求时，
VoidSwitch 仍以流式调用上游，再把结果合并为一个完整响应返回，调用方无需做任何改动。这项合并支持
OpenAI Chat Completions 与 Responses 两种入站协议；通过 `/v1/messages`（Anthropic 协议）发出的非流式请求
无法合并，请改用 `"stream": true`。同样，公开 Responses API 允许的简写 `"input": "一段文本"` 会被自动
转换为消息列表，因为 Codex 上游只接受列表形式。

## 导入 sub2api / CLIProxyAPI 的 Auth 文件

对于 `claude-code`、`grok`、`xai` 等支持导入的供应商，你可以直接导入从
[sub2api](https://github.com/Wei-Shaw/sub2api) 或
[CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI)（cpa）导出的 Auth 凭证，
无需手动逐条整理 access_token / refresh_token。凭据导入面板会出现在这些供应商的密钥页面上。

在密钥页面展开**导入 Auth 文件**，然后：

1. **选择文件**上传一个或多个 `.json` / `.jsonl` 文件，或直接把内容**粘贴**到文本框。
   两种方式可以同时使用，会一并导入。
2. 可选地填写**池**标签，导入的密钥会归入该池。
3. 点击**导入**。完成后会提示导入数量、重复数量与跳过数量。

支持的格式：

- **CLIProxyAPI（cpa）** — `auths/` 目录下的单个账号 JSON、多个账号组成的 JSON 数组，
  或每行一个 JSON 的 JSONL。OAuth 账号会被还原为凭证包（含过期时间自动刷新），
  API Key 账号则作为静态密钥导入。
- **sub2api** — 后台**导出**得到的数据文件（包含 `accounts` 数组），或单个账号对象。
  请使用**导出**接口获取的文件：普通接口返回的凭证是脱敏的，无法导入。

注意事项：

- VoidSwitch 能自动刷新 **Claude** 和 **xAI（Grok）** 的 OAuth 凭证；其他平台的 OAuth 会作为
  静态令牌导入，过期后需要重新导入。
- **Grok（xAI）** — 一个 Grok 账号可能有两种可用凭证，导入时按以下优先级处理：
  - 若账号包含**原始 SSO Token**（`sso_token` / `ssoToken` / `sso` 字段，可带或不带 `sso=`
    前缀），会优先提取该 Token。请把这类凭证导入到 `grok` 供应商，因为 `console.x.ai`
    适配器用的是 SSO Cookie。cpa 的 xai 账号通常直接包含该 Token。
  - 若账号没有 SSO、只有 xAI 的 **OAuth 凭证**（`access_token` / `refresh_token`，例如
    sub2api 仅导出 `refresh_token` 的 Grok 账号），会打包成 OAuth 凭证包导入。请把这类凭证
    导入到 `xai` 供应商（官方 `api.x.ai`），它会在临近过期或收到 401 时自动刷新。
  - 只有当账号既无 SSO，也无 access/refresh token 时，该条目才会被跳过。
- 导入会按密钥指纹**自动去重**，重复的凭证会被跳过而不会重复添加。
- 无法识别或缺少可用凭证的条目会被计入**跳过**数量。

## 显示密钥（仅限所有者）

所有者可以在确认后查看存储密钥的明文。每次显示都会记录在[审计记录](/admin/audit)中。

## 编程式密钥管理

密钥管理已并入[平台 API Key](/admin/platform-api-keys)：为某把 Key 授予
`provider-key:<slug>.*` scope，即可用 `/api/v1/providers/by-slug/<slug>/keys/**`
管理*该供应商的*密钥。旧的 `vsk-…` 令牌与 `/provider-api` 已移除。

| 方法与路径 | 作用 |
| --- | --- |
| `GET /providers/by-slug/{slug}/keys` | 列出该供应商的密钥 |
| `POST /providers/by-slug/{slug}/keys` | 添加密钥（`keys` 可为空） |
| `PATCH /providers/by-slug/{slug}/keys/{id}` | 修改状态 / 权重 / 备注 / 池 |
| `DELETE /providers/by-slug/{slug}/keys/{id}` | 删除密钥 |
| `POST /providers/by-slug/{slug}/keys/reorder` | 重排顺序 |
| `POST /providers/by-slug/{slug}/keys/refresh-balance` | 批量刷新余额 |
| `POST /providers/by-slug/{slug}/keys/cleanup` | 批量清理失效 / 余额不足的密钥 |

scope 必须写明提供商 slug：`provider-key:acme.*` 只能管理 `acme`，触碰其他提供商会被拒绝。