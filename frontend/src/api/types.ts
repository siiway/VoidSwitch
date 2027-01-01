// Types mirroring the backend Pydantic schemas.

export type Role = "owner" | "co-owner" | "admin" | "member";

export interface User {
  id: number;
  sub: string;
  username?: string | null;
  email?: string | null;
  name?: string | null;
  picture?: string | null;
  role: Role;
  // The user's role in the main team (Prism): owner/co-owner/admin/member/null.
  // Used to flag a "local admin override".
  prism_role?: string | null;
  // Prism team ids the user belongs to (snapshot at last login).
  team_ids?: string[];
  // Names of the (custom) role groups the user belongs to.
  // For a role-group-admin viewing the admin user list this is filtered to
  // just the groups the caller manages (so an org admin never learns what
  // *other* groups a user is also in). Staff callers see the full list.
  role_group_names?: string[];
  // For each row on the admin user list, the ids of *the caller's* managed
  // groups this user belongs to — i.e. why this user is visible to me.
  // Populated by the backend to drive per-row "visible via X, Y" chips.
  visible_via_group_ids?: number[];
  enabled: boolean;
  last_login_at?: string | null;
  created_at: string;
  // Role groups the current user is a *read-only observer admin* of.
  // Surfaced only on /api/me (never on the admin user list) so the dashboard
  // knows whether to render the role-group-admin views/hints.
  managed_group_ids?: number[];
  managed_group_names?: string[];
}

export interface Provider {
  id: number;
  uuid?: string | null;
  name: string;
  slug: string;
  type: string;
  base_url: string;
  enabled: boolean;
  models: string[];
  balance_url?: string | null;
  extra_headers: Record<string, string>;
  timeout_seconds: number;
  retry_on_zero_token: boolean;
  drop_opencode_identity_block: boolean;
  // OpenAI-style upstreams: when true, rewrite ``role: "developer"`` messages
  // down to ``role: "system"`` before dispatch. Default true — some upstreams
  // (real OpenAI, etc.) speak the modern schema natively and want the
  // original role, so this can be turned off per provider. Ignored for
  // non-OpenAI-style upstreams.
  normalize_developer_role_to_system: boolean;
  node_group_id: number | null;
  key_select_mode: KeySelectMode;
  rate_limit_cooldown_seconds: number;
  created_at: string;
  updated_at: string;
  key_count: number;
  active_key_count: number;
  supports_balance: boolean;
  supports_import: boolean;
  supports_refresh: boolean;
  supports_oauth: boolean;
  added_by?: number | null;
  added_by_name?: string | null;
  key_api_enabled: boolean;
  key_api_token_preview?: string | null;
  passthrough_enabled: boolean;
  passthrough_models: string[];
  passthrough_mappings?: { exposed: string; upstream: string; pool: string; raw?: string }[];
  passthrough_warnings?: string[];
  new_api_mode: NewApiMode;
  protected_error_retry_enabled: boolean;
  selective_ignore_rules: SelectiveIgnoreRule[];
  // Model-catalog read-only summary (Phase 3 + 4). Optional until the backend
  // lands; the table treats a missing value as "idle".
  catalog_state?: "idle" | "syncing" | "ok" | "failed" | "auth_failed" | "disabled" | "anomaly";
  catalog_model_count?: number;
  catalog_last_success_at?: string | null;
  catalog_anomaly?: boolean;
}

export type NewApiMode = "auto" | "enabled" | "disabled";

export interface SelectiveIgnoreRule {
  name: string;
  enabled: boolean;
  status_codes: string;
  body_substrings: string[];
}

export type KeySelectMode =
  | "round_robin"
  | "random"
  | "fallback"
  | "pinned_round_robin"
  | "pinned_random";

export type NodeType = "direct" | "http" | "socks5" | "agent";

export interface ApiKey {
  id: number;
  provider_id: number;
  key_preview: string;
  pool: string;
  sort_order: number;
  status: string;
  failed_count: number;
  weight: number;
  note?: string | null;
  balance: Record<string, unknown>;
  disabled_reason?: string | null;
  total_requests: number;
  last_used_at?: string | null;
  last_checked_at?: string | null;
  created_at: string;
  disabled_since?: string | null;
  rate_limit_until?: string | null;
  added_by?: number | null;
  added_by_name?: string | null;
}

export interface AuthImportSkipped {
  source: string;
  platform: string;
  reason: string;
}

export interface AuthImportResult {
  imported: number;
  duplicates: number;
  unusable: number;
  by_platform: Record<string, number>;
  by_source: Record<string, number>;
  skipped: AuthImportSkipped[];
  keys: ApiKey[];
}

export interface Node {
  id: number;
  url: string;
  type: NodeType;
  local_address?: string | null;
  enabled: boolean;
  status: string;
  failed_count: number;
  weight: number;
  latency_ms?: number | null;
  latency_ewma?: number | null;
  note?: string | null;
  disabled_reason?: string | null;
  last_used_at?: string | null;
  last_checked_at?: string | null;
  created_at: string;
  token_preview?: string | null;
}

export interface NodeGroupMember {
  node_id: number;
  weight: number;
  pinned?: boolean;
  node_url?: string | null;
  node_note?: string | null;
  node_status?: string | null;
  node_latency_ms?: number | null;
  node_latency_ewma?: number | null;
  rank?: number | null;
}

export interface NodeProbe {
  ok: boolean;
  url: string;
  status_code: number | null;
  latency_ms: number | null;
  error: string | null;
}

export interface NodeGroup {
  id: number;
  slug?: string | null;
  name: string;
  description?: string | null;
  probe_url?: string | null;
  probe_interval_seconds: number;
  is_system: boolean;
  member_count: number;
  members: NodeGroupMember[];
  created_at: string;
  updated_at: string;
}

export interface VoidToken {
  id: number;
  user_id: number;
  username?: string | null;
  user_nickname?: string | null;
  name: string;
  token_prefix: string;
  enabled: boolean;
  auto_disabled?: boolean;
  deleted?: boolean;
  deleted_at?: string | null;
  allowed_models: string[];
  rpm_limit: number;
  daily_quota: number;
  total_requests: number;
  total_tokens: number;
  last_used_at?: string | null;
  expires_at?: string | null;
  created_at: string;
  debug_enabled?: boolean;
}

export interface VoidTokenWithSecret extends VoidToken {
  token: string;
}

// Platform API key: a staff credential (vsapi-…) for /api/v1 and the MCP
// endpoint. `key` exists only in the create/rotate response.
export interface PlatformAPIKey {
  id: number;
  user_id: number;
  user_name?: string | null;
  user_nickname?: string | null;
  name: string;
  key_prefix: string;
  scopes: string[];
  // What the key can actually do now: stored scopes intersected with the owner's
  // current role. Differs from `scopes` after a demotion.
  effective_scopes: string[];
  enabled: boolean;
  disabled_reason?: string | null;
  expires_at?: string | null;
  last_used_at?: string | null;
  created_at: string;
}

export interface PlatformAPIKeyWithSecret extends PlatformAPIKey {
  key: string;
}

export interface PlatformAPIKeyScope {
  scope: string;
  summary: string;
  grantable: boolean;
}

export interface PlatformAPIKeyScopeCategory {
  category: string;
  actions: PlatformAPIKeyScope[];
}

export interface PlatformAPIKeyScopeCatalogue {
  // The only broad shorthand offered: "read".
  broad: PlatformAPIKeyScope[];
  // Actions grouped by category, each offering a select-all.
  categories: PlatformAPIKeyScopeCategory[];
  role: string;
  can_manage_provider_keys: boolean;
  providers: { id: number; slug: string; name: string }[];
}

export interface ModelEntry {
  id: number | null;
  model_id: string;
  display_name?: string | null;
  description?: string | null;
  opencode_config: Record<string, unknown>;
  // OpenCode 2.x (V2) model overrides; kept apart from the V1 block because
  // their shapes differ (capabilities/variants).
  opencode_config_v2: Record<string, unknown>;
  enabled: boolean;
  // Role groups allowed to call this model (moderator always allowed, not listed).
  allowed_role_group_ids: number[];
  // Structured metadata (overrides opencode_config for downstream config).
  limit_context?: number | null;
  limit_input?: number | null;
  limit_output?: number | null;
  reasoning?: boolean | null;
  capabilities: Record<string, unknown>;
  modalities: Record<string, unknown>;
  models_dev_id?: string | null;
  models_dev_synced_at?: string | null;
  // Brand key (e.g. "claude", "deepseek", "openai") selecting the model's icon.
  brand?: string | null;
  // Staff-visible upstream refs reachable through the route (slug/model).
  upstreams: string[];
  added_by_name?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  // Category this model belongs to (null = uncategorised).
  category_id?: number | null;
  category_name?: string | null;
  category_slug?: string | null;
  // True when this is a virtual passthrough model entry (not a real ExposedModel).
  provider?: boolean;
  // Same meaning as `provider`, stated plainly for API and MCP clients.
  passthrough?: boolean;
  provider_name?: string | null;
  provider_slug?: string | null;
  // True when the model's route resolves to no enabled upstream.
  unserved?: boolean;
  health?: ModelHealth | null;
}

export interface ModelCategory {
  id: number;
  name: string;
  slug: string;
  position: number;
  created_at?: string;
  updated_at?: string;
}

export interface RouteUpstream {
  add_extra?: boolean;
  id?: number;
  provider_id?: number | null;
  provider_name?: string | null;
  provider_slug?: string | null;
  upstream_model: string;
  weight: number;
  enabled: boolean;
  key_pool: string;
  group_position?: number;
  position?: number;
  cooldown_status_codes?: number[];
  cooldown_seconds?: number;
}

export type UpstreamSelectMode = "" | "best" | "balanced" | "pinned_best" | "pinned_balanced";
export type UpstreamRankAlgorithm = "" | "weighted" | "tiered";
export type UpstreamAllCooledBehavior = "" | "fail_fast" | "ignore_cooldown";

export interface Route {
  id?: number;
  exposed_model_id: number;
  upstream_select_mode: UpstreamSelectMode;
  upstream_rank_algorithm: UpstreamRankAlgorithm;
  max_upstream_attempts: number;
  upstream_all_cooled_behavior: UpstreamAllCooledBehavior;
  upstreams: RouteUpstream[];
}

export interface ModelWithRoute extends ModelEntry {
  route?: Route | null;
}

export type ModelHealthStatus =
  | "healthy"
  | "degraded"
  | "unavailable"
  | "learning";

export interface UpstreamHealth {
  upstream_id: number;
  provider_id?: number | null;
  provider_name?: string | null;
  provider_slug?: string | null;
  upstream_model: string;
  status: ModelHealthStatus;
  success_rate?: number | null;
  ttft_ms?: number | null;
  samples?: number;
  requests?: number;
  consecutive_failures?: number;
  cooled_until?: string | null;
}

export interface ModelDetailResponse {
  model_id: string;
  health: ModelHealth | null;
  // Staff-only: which route candidates can serve this model, with their own
  // recent figures. Absent for a member.
  upstreams?: UpstreamHealth[];
}

export interface ModelHealth {
  model_id: string;
  status: ModelHealthStatus;
  best_success_rate?: number | null;
  best_ttft_ms?: number | null;
  upstreams?: UpstreamHealth[];
  recent_success_rate?: number | null;
  recent_request_count: number;
  recent_since?: string | null;
  recent_avg_ttft_ms?: number | null;
  sufficient_data: boolean;
  // Throughput over the sampled window: total tokens / summed request seconds.
  tokens_per_second?: number | null;
}

export interface NodeHealthSample {
  ts: string;
  success: boolean;
  latency_ms?: number | null;
  source: "probe" | "request";
  status_code?: number | null;
}

export interface NodeHealth extends Node {
  score: number;
  groups: string[];
  samples: NodeHealthSample[];
}

export interface ModelsDevSearchResult {
  results: Record<string, unknown>[];
  synced: boolean;
}

// Role groups ("身份组").
export type TeamRole = "owner" | "co-owner" | "admin" | "member";

// What a mapping hands out: "member" (model access) or "admin" (read-only
// observer view over the group's users / stats / logs). See CONTEXT.md.
export type RoleGroupGrants = "member" | "admin";

export interface RoleGroupMapping {
  id: number;
  team_id: string;
  min_role: TeamRole;
  grants: RoleGroupGrants;
}

export interface RoleGroupMappingIn {
  team_id: string;
  min_role: TeamRole;
  grants: RoleGroupGrants;
}

export interface RoleGroup {
  id: number;
  slug?: string | null;
  name: string;
  description?: string | null;
  builtin: boolean;
  // Per-user call rate limit for this group's members on the OpenAI/Anthropic
  // gateway endpoints. 0 = unlimited.
  call_rate_limit_window_seconds: number;
  call_rate_limit_max_requests: number;
  mappings: RoleGroupMapping[];
  member_count: number;
  // How many exposed models grant access through this group.
  model_count: number;
  created_at: string;
  updated_at: string;
}

export interface RoleGroupMember {
  user_id: number;
  name: string;
  nickname?: string | null;
  email?: string | null;
  role: Role;
  source: "auto" | "manual";
  enabled: boolean;
  // True when this user is *also* an admin of the group (read-only observer).
  // Admin-only users (no membership) still appear in the member list with
  // is_admin=true.
  is_admin?: boolean;
}

// Scoped stats for a role-group admin's dashboard card. Deliberately omits
// platform-wide provider/keys/proxies figures.
export interface GroupStats {
  group_ids: number[];
  group_names: string[];
  users: number;
  tokens: number;
  requests_24h: number;
  success_24h: number;
  failures_24h: number;
  tokens_24h: number;
  success_rate_24h: number;
  avg_first_token_ms_24h?: number | null;
  avg_tokens_per_request_24h: number;
}

export interface Announcement {
  id: number;
  title: string;
  body: string;
  created_by?: number | null;
  created_by_name?: string | null;
  created_by_role: Role;
  edited: boolean;
  target_role_group_ids: number[];
  created_at: string;
  updated_at: string;
  // Whether the current user may edit/delete this announcement.
  can_manage: boolean;
}

export interface ModelSyncResult {
  added: number;
  total: number;
}

export interface Stats {
  providers: number;
  active_keys: number;
  total_keys: number;
  active_proxies: number;
  total_proxies: number;
  users: number;
  tokens: number;
  requests_24h: number;
  success_24h: number;
  failures_24h: number;
  tokens_24h: number;
  success_rate_24h: number;
  avg_first_token_ms_24h?: number | null;
  avg_tokens_per_request_24h: number;
}

export interface AuditLog {
  id: number;
  ts: string;
  actor_sub?: string | null;
  actor_name?: string | null;
  action: string;
  // "admin" (management surface) or "self" (a user's own account/tokens).
  scope: string;
  target_type?: string | null;
  target_id?: string | null;
  target_label?: string | null;
  detail: Record<string, unknown>;
  ip?: string | null;
  user_agent?: string | null;
  has_sensitive?: boolean;
  // Platform API key fingerprint that performed the action; null for a browser
  // session.
  credential?: string | null;
  credential_key?: {
    id: number;
    name: string;
    fingerprint: string;
  } | null;
}

export interface AuditActor {
  sub: string;
  name: string;
}

export interface AuditFilterOptions {
  actions: string[];
  scopes: string[];
  target_types: string[];
  actors: AuditActor[];
  credentials: string[];
}

export interface TokenRef {
  id: number;
  name: string;
  user_sub?: string | null;
  user_name?: string | null;
}

export interface RequestFilterOptions {
  models: string[];
  providers: string[];
  users: AuditActor[];
  tokens: TokenRef[];
}

export interface RequestLog {
  id: number;
  ts: string;
  started_at?: string | null;
  finished_at?: string | null;
  first_token_ms?: number | null;
  req_status?: string | null;
  client_ip?: string | null;
  user_sub?: string | null;
  user_name?: string | null;
  user_nickname?: string | null;
  token_id?: number | null;
  token_name?: string | null;
  token_owner_name?: string | null;
  token_owner_nickname?: string | null;
  provider_name?: string | null;
  model?: string | null;
  upstream_model?: string | null;
  inbound_style?: string | null;
  upstream_style?: string | null;
  status_code?: number | null;
  success: boolean;
  latency_ms?: number | null;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  stream: boolean;
  attempts: number;
  provider_attempts: number;
  network_attempts: number;
  error?: string | null;
  user_agent?: string | null;
  client_type?: string | null;
  is_opencode?: boolean;
  opencode_plugin?: string | null;
  debug?: boolean;
  conversation_id?: number | null;
  message_id?: number | null;
  run_id?: number | null;
  chat_user_id?: number | null;
  chat_available?: boolean;
}

export interface RequestLogAttempt {
  attempt: number;
  provider_attempt?: number;
  skipped?: boolean;
  reason?: string | null;
  provider?: string | null;
  provider_id?: number | null;
  key_id?: number | null;
  key_preview?: string | null;
  pool?: string | null;
  upstream_model?: string | null;
  method?: string | null;
  url?: string | null;
  proxy_url?: string | null;
  local_address?: string | null;
  // Coarse egress class the backend substitutes for proxy_url/local_address
  // when the caller may not see the exact egress address.
  route_type?: string | null;
  req_headers?: Record<string, unknown> | null;
  req_body?: unknown;
  status_code?: number | null;
  error_class?: string | null;
  network_error?: boolean;
  error?: string | null;
  // Why a context.Canceled failure happened: "client" when the caller hung up,
  // "server" when our own context was cancelled (deadline, shutdown, lease).
  cancel_source?: string | null;
  resp_headers?: Record<string, unknown> | null;
  resp_body?: unknown;
  // Token usage this attempt produced (omitted when it produced none).
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  duration_ms?: number | null;
  // Upstream connect time (DNS + TCP + TLS) in ms; absent when unmeasured.
  connect_ms?: number | null;
  network_attempts?: Array<{
    attempt: number;
    node_id?: number | null;
    node_note?: string | null;
    route_type?: "direct" | "proxy" | "local" | "agent";
    status_code?: number | null;
    error?: string | null;
    pool_timeout?: boolean;
    deadline_timeout?: boolean;
    duration_ms?: number | null;
  }>;
  original_classification?: string | null;
  final_classification?: string | null;
  policy_action?: string | null;
  provenance?: string | null;
  matched_rule_name?: string | null;
  rule_status_matched?: boolean;
  rule_body_matched?: boolean;
  protected_repeat_used?: boolean;
  repeat_of_provider_attempt?: number | null;
}

export interface RequestLogDetail extends RequestLog {
  key_id?: number | null;
  key_preview?: string | null;
  proxy_id?: number | null;
  proxy_url?: string | null;
  upstream_url?: string | null;
  req_method?: string | null;
  debug_attempts?: RequestLogAttempt[] | null;
  attempts_summary?: RequestLogAttempt[] | null;
}

// Minimal runtime shape check for a request-log payload. Catches API drift at
// the boundary instead of trusting a blind `as` cast: the extra RequestLogDetail
// fields are all optional, so a valid RequestLog *is* a valid RequestLogDetail.
export function isRequestLog(value: unknown): value is RequestLog {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "number" &&
    typeof v.success === "boolean" &&
    typeof v.total_tokens === "number"
  );
}

export interface Page<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

export interface UsageTotals {
  requests: number;
  success: number;
  failures: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface UsageBucket extends UsageTotals {
  period: string;
  avg_first_token_ms?: number | null;
}

export interface UsageGroupRow extends UsageTotals {
  key: string;
  label: string;
  sublabel?: string | null;
  avg_first_token_ms?: number | null;
}

export interface UsagePerformance {
  avg_first_token_ms?: number | null;
  avg_latency_ms?: number | null;
  avg_tokens_per_request: number;
  stream_requests: number;
  non_stream_requests: number;
}

export interface StatusCount {
  status_code: number;
  count: number;
}

export interface UsageAnalytics {
  // "all" (staff, platform-wide) or "self" (member, own traffic only).
  scope: "all" | "self";
  totals: UsageTotals;
  daily: UsageBucket[];
  weekly: UsageBucket[];
  monthly: UsageBucket[];
  yearly: UsageBucket[];
  // Mode-B "over time": a single series at an auto-picked granularity for the
  // selected window (null in modes A/C).
  windowed_series?: UsageBucket[] | null;
  windowed_granularity?: string | null;
  by_user: UsageGroupRow[];
  by_token: UsageGroupRow[];
  by_model: UsageGroupRow[];
  by_provider: UsageGroupRow[];
  performance: UsagePerformance;
  status_codes: StatusCount[];
}

export interface HeatmapDay {
  date: string; // YYYY-MM-DD (UTC)
  tokens: number;
  requests: number;
}

export interface HeatmapStats {
  cumulative_tokens: number;
  peak_tokens: number;
  longest_task_seconds: number;
  current_streak: number;
  longest_streak: number;
  active_days: number;
}

export interface Heatmap {
  scope: "self" | "site" | "user";
  retention_days: number;
  window_days: number;
  stats: HeatmapStats;
  days: HeatmapDay[];
  label?: string | null;
}

export interface HeatmapBundle {
  personal: Heatmap;
  site?: Heatmap | null;
}

export interface AdapterMeta {
  type: string;
  style: string;
  default_base_url: string;
  default_models: string[];
  supports_balance: boolean;
  supports_import: boolean;
  supports_oauth: boolean;
}

export interface SystemInfo {
  version: string;
  commit?: string | null;
  adapters: AdapterMeta[];
  tasks: TaskStatus[];
}

export interface AuthConfig {
  configured: boolean;
  dev_mode: boolean;
  issuer: string;
  login_url?: string;
  version: string;
  commit?: string | null;
  chat_preset_questions?: string[];
  opencode_default_model?: string;
  opencode_small_model?: string;
  logs_page_size?: number;
  model_health_recent_request_count?: number;
  proxy_switching_enabled?: boolean;
  /** The site's brand colour as a hex string; empty for the default blue. */
  accent_color?: string;
  docs_url?: string;
  models_card_min_width?: number;
  models_card_max_width?: number;
  announcements_home_count?: number;
}

export interface ChatConversation {
  id: number;
  user_id: number;
  version: number;
  title: string;
  model: string;
  persona_revision_id?: number | null;
  archived_at?: string | null;
  last_activity_at: string;
  bytes: number;
}

export interface ChatConversationMessage {
  id: number;
  conversation_id: number;
  seq: number;
  run_id?: number | null;
  role: string;
  content: string;
  state: string;
  bytes: number;
  created_at: string;
}

export interface ChatStorageLimits {
  max_conversations: number;
  max_bytes: number;
  auto_cleanup: boolean;
  sources: Record<string, string>;
}

export interface ChatStorageUsage extends ChatStorageLimits {
  user_id?: number;
  conversations?: number;
  used_bytes?: number;
  reserved_bytes?: number;
  available_bytes?: number;
  over_limit?: string[];
  cleanup_candidates?: number;
}

export interface ChatPolicyResponse {
  max_conversations: number | null;
  max_bytes: number | null;
  auto_cleanup: boolean | null;
  usage: ChatStorageUsage;
  inherited?: ChatStorageLimits;
}

export interface LoginTokenStatus {
  enabled: boolean;
  prefix?: string | null;
}

export interface LoginTokenWithSecret extends LoginTokenStatus {
  token: string;
}

export interface TaskStatus {
  name: string;
  interval_seconds: number;
  enabled: boolean;
  runs: number;
  last_run?: string | null;
  last_error?: string | null;
}
