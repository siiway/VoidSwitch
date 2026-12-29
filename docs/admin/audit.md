# 审计与机密

每项管理操作都记录在**审计记录**中，可在**日志**页面下的**审计**选项卡中查看（**管理人员**）。

## 记录了什么

每条记录包含：

- **操作者** — 稳定的 `名称#id` 标签加上原始 subject；
- **操作** — 一个 `资源.动词` 字符串（例如 `provider.update`、
  `announcement.update`、`key.reveal`）；
- **范围** — `admin`（管理界面）、`self`（用户操作自己的资源）或 `system`（后台任务）；
- **目标**、**详情**（非机密上下文）、IP 和 User Agent；
- **凭据** — 若操作来自[平台 API Key](/admin/platform-api-keys)，记录该 Key 的指纹
  （`vsapi-ab12cd…wxyz`）与协议（`rest` / `mcp`），浏览器会话则为空。

登录也会记录，并区分方式：交互式 Prism 登录（`auth.login`）与**登录 token** 登录
（`auth.token_login`，详情中带 `method: login_token` 与令牌指纹）。因此当有人用紧急登录
token 进入控制台时，审计记录会明确体现这一点。

使用过滤器（操作、范围、操作者、目标类型、IP / User-Agent、凭据以及**时间范围**）和搜索来缩小记录范围，
并使用"跳转到 ID"定位到特定记录。时间范围支持最近 1 小时 / 24 小时 / 7 天 / 30 天等快捷区间，
或自定义精确的起止时刻。

请求日志中的 Void-Token 会显示为 `名称#id`，下方小字显示创建者；即使令牌后来被删除，
仍会保留这些识别信息，便于追溯调用来源。

## 机密（仅限所有者）

某些操作携带**敏感上下文**，绝不能出现在明文记录中 — 例如：

- 添加或删除的密钥/令牌的明文；
- 机密供应商认证请求头；
- **已编辑公告的修改前后内容**。

这些信息**静态加密存储**并标记为"敏感"指示器。
所有者（或 co-owner）可以在二次确认后**显示**一条 — 显示操作本身也会被审计，
因此始终有谁查看了什么的记录。

## 聊天与审阅的审计

聊天产生的平台操作同样写入审计，并在详情里带有 `via=chat`，同时记录真实用户、会话、消息、模型、工具调用（仅保留调用标识哈希）、scope、授权依据（`summary` / `pregrant` / `once` / `grant`）及结果状态。

- **工具调用** — `chat.tool.requested`、`approved`、`denied`、`success`、`dispatched`、`failed`、`unknown`、`expired`、`cancelled`、`revoked`；不记录原始消息正文、完整工具参数或凭据。
- **授权变更** — `chat.grants.replace`，记录本对话替换后的 scope 列表。
- **存储策略** — `chat.policy.update`（用户/身份组覆盖）与 `chat.storage.auto_cleanup`（自动清理删除的会话数与释放字节数）。
- **MCP 目录** — `chat.mcp.catalog.create` / `update` / `delete`。
- **跨用户审阅** — `chat.review`（会话/消息审阅）与 `request_log.review`（从请求日志打开聊天）；仅记录查看者、目标用户、关联 ID 与结果，不含正文。
- **拒绝发送** — `chat.run.denied`，记录被拒绝的模型访问或限流状态。

通过平台 API Key 执行的操作仍按 `rest` / `mcp` 标记来源，但平台 API Key 不能访问聊天会话、审批或授权接口。

## 保留

审计记录根据[设置](/admin/settings)中的**审计日志保留**窗口进行清理
（`0` = 永久保留）。所有者也可以触发立即清理。
