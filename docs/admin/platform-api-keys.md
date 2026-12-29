# 平台 API Key

Owner 和 Co-owner 可点击创建按钮旁的眼睛图标，在「Reveal 密钥」中输入完整密钥，查看匹配的平台 API Key 名称、编号、所属用户和状态。「全部」范围也包含平台 API Key。查询不会显示密钥原文。

**平台 API Key**（`vsapi-…`）是管理人员（owner / co-owner / admin）专用的自动化
凭据。一把 Key 同时驱动两个入口：

| 入口 | 地址 | 用途 |
| --- | --- | --- |
| REST | `/api/v1/**` | 与 MCP 工具一一对应的 HTTP 接口 |
| MCP | `/api/v1/mcp` | MCP Streamable HTTP，供 AI Agent 调用 |

它与 [Void-Token](/admin/tokens) 完全分离：Void-Token 只能调用网关（`/v1`），
平台 API Key 只能调用管理面，两者互不通用。

## 创建与 scope

控制台侧边栏 → **平台 API Key** → **创建 API Key**。密钥明文只显示一次，创建后
可与调用指南一起复制。

每把 Key 携带一组 **scope**，写法是 `分类.动作`（例如 `model.edit`）：

| scope 写法 | 含义 |
| --- | --- |
| `read` | 除显式授权外的所有只读动作 |
| `model.*` | 整个分类（显式授权动作除外） |
| `model.edit` | 单个动作 |
| `provider-key:acme.*` | 该提供商（slug 为 `acme`）的上游密钥管理（仅所有者可授予） |

动作按 `分类.动词` 命名，覆盖模型（`model.*`）、模型分类（`category.*`）、提供商
（`provider.list/get/edit/update/delete`）、提供商密钥（`provider-key.*`）、提供商目录
（`provider-catalog.*`）、节点（`node.*`）、节点组（`node-group.*`）、用户（`user.*`）、身份组（`role-group.*`）、
平台 API Key 自身（`api-key.*`）、请求日志（`request-log.*`）、审计日志
（`audit-log.*`）、公告（`announcement.*`）、统计（`stats.get`）与设置（`setting.*`）。

`*.edit` 是**创建**，`*.update` 是**修改既有对象**，两者是不同的 scope：只授予
`provider.edit` 只能新建提供商，改不了已有的。

### 显式授权动作

部分动作必须**显式授权**：Key 必须直接写出该动作名。`*`、`read` 与分类通配符（`model.*`、`provider-catalog.*` 等）都不会覆盖它们，通配符展开和 scope 选择器也只有在选中确切 scope 时才会带上它们。

REST 与 MCP 一一对应：表中路径相对于 `/api/v1`，MCP 工具名为 `vs_` 加把点换成下划线的 scope（例如 `model.create` → `vs_model_create`）。

| scope | REST | 用途 |
| --- | --- | --- |
| `model.create` | `POST /models` | 创建暴露模型（可带初始路由） |
| `model.batch-delete` | `POST /models/batch-delete` | 一次删除多个暴露模型 |
| `model.clean` | `POST /models/clean` | 删除已无可用路由的暴露模型 |
| `model.passthrough.delete` | `DELETE /models/passthrough/:slug/*exposed` | 从某提供商的直通白名单移除一个模型 id |
| `model.provider-group.delete` | `DELETE /model-provider-groups/:slug` | 停用提供商的直通命名空间并移除其模型行 |
| `model.models-dev.search` | `GET /models-dev/search` | 搜索已同步的 models.dev 目录 |
| `model.models-dev.sync` | `POST /models-dev/sync` | 同步 models.dev 目录 |
| `category.update` | `PATCH /model-categories/:id` | 更新模型分类 |
| `category.delete` | `DELETE /model-categories/:id` | 删除模型分类 |
| `provider-catalog.types` | `GET /providers/catalog/types` | 列出内置提供商适配器类型 |
| `provider-catalog.get` | `GET /providers/:id/catalog` | 读取提供商合并目录、同步设置与状态 |
| `provider-catalog.changes` | `GET /providers/:id/catalog/changes` | 读取提供商目录的近期变更记录 |
| `provider-catalog.preview` | `GET /providers/:id/catalog/preview` | 预览提供商目录同步将要请求的 URL |
| `provider-catalog.update` | `PATCH /providers/:id/catalog/settings` | 更新提供商目录同步设置 |
| `provider-catalog.sync` | `POST /providers/:id/catalog/sync` | 立即触发提供商目录同步 |
| `provider-catalog.extra.create` | `POST /providers/:id/catalog/extra` | 向提供商目录添加额外模型 |
| `provider-catalog.extra.update` | `PATCH /providers/:id/catalog/extra/*model_id` | 更新提供商目录中的额外模型 |
| `provider-catalog.extra.delete` | `DELETE /providers/:id/catalog/extra/*model_id` | 删除提供商目录中的额外模型 |
| `provider-catalog.convert` | `POST /providers/:id/catalog/convert` | 将发现的目录模型转为额外模型 |
| `provider-catalog.accept-empty` | `POST /providers/:id/catalog/accept-empty` | 接受提供商的上游空目录 |
| `provider-catalog.follow-upstream` | `POST /providers/:id/catalog/follow-upstream` | 移除重叠的额外模型，使提供商跟随上游目录 |
| `provider-catalog.batch-enable` | `POST /providers/catalog/batch-enable` | 批量启用或禁用多个提供商的目录同步 |
| `role-group.update` | `PATCH /role-groups/:id` | 更新身份组（同时也是仅所有者动作） |
| `role-group.stats` | `GET /role-groups/stats` | 读取身份组流量统计 |
| `announcement.update` | `PATCH /announcements/:id` | 更新公告 |
| `node-group.list` | `GET /node-groups` | 列出节点组 |
| `node-group.members.update` | `PUT /node-groups/:id/members` | 更新节点组成员 |

**Key 的权限 = 自己的 scope ∩ 拥有者当前角色的可授予范围。** 因此：

- 创建时只能勾选自己角色有权限的项（所有者才有提供商密钥管理与删除提供商）；
- 角色被降级后，超出新范围的 scope 立即失效，无需改动 Key；
- 失去管理人员身份时该用户的全部 Key 会被停用（状态显示"已停用 —— 失去管理人员权限"），**重新获得身份后需要手动启用**，不会静默恢复。

## 权限边界

**无法读取已存储的机密。** 不存在 `*.reveal` 动作：上游密钥明文、审计敏感载荷、
Void-Token 明文都无法通过平台 API Key 获取。上游密钥列表也不返回 `key_preview`
（控制台里那是首尾各 4 个字符的半明文）；请求日志的详细轨迹对非所有者一律按管理
人员的脱敏投影返回，不含请求体。

**仅管理人员可用。** 非 staff 用户调用会被直接拒绝（403），即便 Key 行仍为启用。

**部分动作仅所有者可用，且不能授予他人。** 下列动作在控制台里本就挂在
`RequireOwner` 之后，平台 API Key 同样保持这一限制：管理员既无法把它们写进 Key，
也无法用 `*` 通配符绕过。

| 动作 | 说明 |
| --- | --- |
| `user.edit` | 修改用户角色 / 启用状态（防止自我提权） |
| `setting.edit` | 修改全局设置 |
| `provider.delete` | 删除提供商 |
| `node.delete` | 删除节点 |
| `role-group.edit` / `.update` / `.delete` / `.member.remove` | 身份组写操作 |
| `model.route.clear-cooldown` | 清除上游冷却 |
| `provider-key:<slug>.*` | 管理某个提供商的上游密钥 |

管理员的 `*` 与分类通配符（`model.*`）在授权时都会**展开为当前角色仍可做的具体动作**，
因此不会带出上表里的 owner-only 项；`*` 也不会因为降级而直接失效。

`api-key.*` 只能管理**自己名下**的 Key，无法读取或改写其他管理人员的凭据。

**不提供：** 跨用户密钥管理（控制台中仅所有者可用的「显示所有人的 API Key」操作没有对应的平台 API 动作）、明文读取、登录与会话管理，以及仅限浏览器的内置聊天（`/api/me/chat/models`、`/api/me/chat/completions`，它使用控制台会话，不是平台 API 的 scope）。

**聊天相关接口不对外部平台 API 开放。** 会话、消息、人格、技能、MCP 目录与凭据、授权、审批、用量与策略接口（`/api/me/chat/*` 下的非模型端点）全部依赖浏览器会话；Platform API Key 没有对应的 scope，调用会被拒绝。聊天内 AI 可代为执行的平台动作由服务端工具目录选择，并按当前角色与对话授权实时校验，不借用 Key 的 scope。请求日志的聊天关联（会话/消息/运行 ID 及“在聊天中打开”）只返回给会话所有者与 owner / co-owner，平台 API 客户端永远看不到这些字段或聊天正文。

## 跨用户管理（仅所有者）

页面上「显示所有人的 API Key」默认关闭。打开后（仅 owner / co-owner 可见）会列出每个用户各自的密钥，
多出**所属用户**与**创建时间**两列，并可按用户、状态、scope 和到期时间筛选。创建入口始终只为**本人**创建，
不存在替他人代建的入口。

所有者/联合所有者对**他人**的密钥可以：查看元数据、改名、**增减 scope**、缩短或延长（乃至取消）到期、
停用、删除。但**不能**代创建、查看明文、**重新启用**或**轮换**——这些始终由密钥拥有者本人操作。

关键在于：编辑他人的 scope 时，权限上限是**目标用户当前的角色的可授予范围**，而不是操作者自己的角色。
因此所有者无法把某个 owner-only scope 塞进一名 admin 的密钥，降级后的 admin 也无法被赋予更高权限。
选择器同样按目标角色过滤；已存储但超出目标角色范围的 scope 会单独标为**已失效**，可逐个移除，
保存时若未改动 scope 则原样保留。状态列同时区分“已授予”（存储值）与“实际生效”（当前角色下仍有效）。

接口区分**未传 `expires_at`** 与**显式清空**：只改名不会顺带清掉已有到期；要取消到期需显式传 `null`。
每次改动都会写入审计，记录操作者、目标用户、Key ID、变更前后的 scope 与到期信息，但不记录明文。

页面里显示的 scope 是**存储值**；角色被降级后，`实际生效` 的数量会变小，
它才是 `/api/v1`、MCP 与 `/whoami` 真正执行的集合。

## 调用示例

### MCP 客户端

聊天消息的分叉、重新生成和删除仅允许本人在控制台操作，MCP 和 REST 均不提供这些操作。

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

`tools/list` 返回的正是该 Key 的 scope 覆盖的工具集合，工具名是 `vs_` 加 scope
把点换成下划线（`model.edit` → `vs_model_edit`）。不在 scope 内的工具根本不出现在
列表里。

结果同时走两条通道：`content` 里是该处理函数原样输出的 JSON 文本，
`structuredContent` 是同一份数据的对象形式。MCP 规定 `structuredContent` 必须是
对象，所以列表类工具（`vs_model_list`、`vs_node_list` 等）把它包一层
`{"items": [...]}`；只有一个值的工具包成 `{"result": …}`。按 `content` 解析的客户端
不受影响。

`vs_model_delete` 与模型页的删除语义一致：id 可能只是一张模型卡片、只是提供商
passthrough 白名单里的一条，或者两者兼具；两者兼具时会一起删除。纯直通 id 也能
直接删除，不必先建元数据。

### REST

```bash
curl -s https://voidswitch.example.com/api/v1/whoami \
  -H "Authorization: Bearer vsapi-…"

curl -s https://voidswitch.example.com/api/v1/models \
  -H "Authorization: Bearer vsapi-…"
```

`/whoami` 返回拥有者、角色、生效 scope 与可调用的动作，适合在发正式请求前自检。

`/api/v1/models`（以及 `vs_model_list` / `vs_model_get`）的每个模型都带 `passthrough` 字段：
`true` 表示该模型由提供商的直通白名单直接服务、没有自己的路由。它与 `provider` 字段含义相同、
始终一致，`provider_name` / `provider_slug` 指出服务它的提供商。网关的 `/v1/models` 保持标准
OpenAI 格式，不带这些字段。

### Python SDK

仓库内附带 SDK（`sdk/python`）：

```python
from voidswitch import Client

vs = Client("https://voidswitch.example.com", api_key="vsapi-…")
for model in vs.models.list():
    print(model["model_id"], model["enabled"])
```

## 日志的两级读取

`request-log.get` 返回一条请求记录的行投影（身份、状态、耗时、token 数）；
`request-log.get-debug` 额外返回路由与故障转移轨迹。轨迹里的请求体只对所有者可见，
其他角色拿到的是脱敏投影。

## 限流

平台 API 按 **每个 Key** 计数，默认 20 秒 30 次，可在[设置](/admin/settings)的
**平台 API** 分组调整（`0` 表示不限）。超限返回 `429`。

## 审计

通过平台 API Key 执行的操作照常写入[审计记录](/admin/audit)，并额外记录：

- **凭据** —— 该 Key 的指纹（`vsapi-ab12cd…wxyz`）；
- 详情中的 `via` —— `rest` 或 `mcp`。

因此"谁、用哪把 Key、通过哪种协议做了什么"都能从一条记录里读出来。
