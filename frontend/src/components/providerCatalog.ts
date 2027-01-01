// Provider model catalog: the API contract (Phase 3 + 4 backend) and the small
// pure helpers the Providers page needs. Kept out of api/types.ts so the shared
// module stays untouched while the catalog is still landing.

import { api } from "../api/client";

export type CatalogState =
  | "idle"
  | "syncing"
  | "ok"
  | "failed"
  | "auth_failed"
  | "disabled"
  | "anomaly";

export interface CatalogSettings {
  enabled: boolean;
  interval_seconds: number;
  effective_interval_seconds: number;
  sync_url: string;
  sync_method: string;
  sync_key_id: number | null;
  config_version: number;
  source_fingerprint: string;
  resolved_url: string;
  auto_passthrough?: boolean;
}

export interface CatalogStatus {
  state: CatalogState;
  last_attempt_at: string | null;
  last_success_at: string | null;
  last_error: string | null;
  auth_failed: boolean;
  model_count: number;
  consecutive_failures: number;
  next_attempt_at: string | null;
  empty_catalog_pending: boolean;
  overlap_prompt: string[];
}

export interface CatalogRouteReference {
  route_id: number;
  exposed_model_id: string;
  provider_slug: string;
}

export interface CatalogPassthroughReference {
  exposed: string;
  pool: string;
}

export interface CatalogModel {
  upstream_model_id: string;
  display_name: string | null;
  description: string | null;
  limit_context: number | null;
  limit_input: number | null;
  limit_output: number | null;
  modalities: Record<string, unknown>;
  capabilities: Record<string, unknown>;
  extra: Record<string, unknown>;
  source: string;
  sources: string[];
  first_seen_at: string | null;
  last_seen_at: string | null;
  missing: boolean;
  references: {
    route_upstreams: CatalogRouteReference[];
    passthrough: CatalogPassthroughReference[];
  };
}

export interface CatalogAnomaly {
  empty_catalog_pending: boolean;
  source_changed: boolean;
  missing_referenced: string[];
  overlap_extra_models: string[];
}

export interface CatalogPayload {
  provider_id: number;
  provider_slug: string;
  provider_name: string;
  provider_enabled: boolean;
  settings: CatalogSettings;
  status: CatalogStatus;
  anomaly: CatalogAnomaly;
  counts: { snapshot: number; extra: number; total: number };
  models: CatalogModel[];
}

export interface CatalogChange {
  id: number;
  created_at: string;
  kind: "added" | "removed" | "metadata";
  upstream_model_id: string;
  before: unknown;
  after: unknown;
}

/** One raw upstream model-list snapshot diff (git-style unified diff). */
export interface CatalogSnapshotDiff {
  id: number;
  created_at: string;
  diff: string;
  is_first: boolean;
}

export interface CatalogPreview {
  resolved_url: string;
  origin: string;
  base_origin: string;
  same_origin: boolean;
  anonymous: boolean;
  uses_key: boolean;
  warning: string | null;
}

export interface SyncResult {
  state: string;
  added: string[];
  removed: string[];
  metadata: string[];
  model_count: number;
  empty_catalog_pending: boolean;
  auth_failed: boolean;
  message: string;
}

export interface ExtraModelInput {
  upstream_model_id: string;
  display_name?: string | null;
  description?: string | null;
  limit_context?: number | null;
  limit_input?: number | null;
  limit_output?: number | null;
  modalities?: Record<string, unknown>;
  capabilities?: Record<string, unknown>;
  extra?: Record<string, unknown>;
}

/** A model id may contain `/` (`@cf/meta/...`), so encode segment-by-segment and
 *  keep the slashes the trailing `*modelId` route expects. */
function modelPath(id: string): string {
  return id.split("/").map(encodeURIComponent).join("/");
}

export const providerCatalogApi = {
  get: (id: number) => api.get<CatalogPayload>(`/api/admin/providers/${id}/catalog`),
  settings: (id: number, body: Partial<Pick<CatalogSettings, "enabled" | "interval_seconds" | "sync_url" | "sync_method" | "sync_key_id" | "auto_passthrough">>) =>
    api.patch<{ settings: CatalogSettings }>(`/api/admin/providers/${id}/catalog/settings`, body),
  sync: (id: number, acceptEmpty = false) =>
    api.post<SyncResult>(`/api/admin/providers/${id}/catalog/sync`, { accept_empty: acceptEmpty }),
  preview: (id: number, query: { url: string; method: string; key_id?: number | null }) =>
    api.get<CatalogPreview>(`/api/admin/providers/${id}/catalog/preview`, {
      url: query.url,
      method: query.method,
      key_id: query.key_id ?? undefined,
    }),
  changes: (id: number, limit = 30) =>
    api.get<{ changes: CatalogChange[]; diffs: CatalogSnapshotDiff[] }>(`/api/admin/providers/${id}/catalog/changes`, { limit }),
  addExtra: (id: number, body: ExtraModelInput) =>
    api.post<{ model: CatalogModel }>(`/api/admin/providers/${id}/catalog/extra`, body),
  updateExtra: (id: number, modelId: string, body: Partial<ExtraModelInput>) =>
    api.patch<{ model: CatalogModel }>(`/api/admin/providers/${id}/catalog/extra/${modelPath(modelId)}`, body),
  deleteExtra: (id: number, modelId: string) =>
    api.del<void>(`/api/admin/providers/${id}/catalog/extra/${modelPath(modelId)}`),
  convert: (id: number, modelIds: string[]) =>
    api.post<{ converted: string[] }>(`/api/admin/providers/${id}/catalog/convert`, { model_ids: modelIds }),
  acceptEmpty: (id: number) =>
    api.post<{ accepted: boolean }>(`/api/admin/providers/${id}/catalog/accept-empty`),
  followUpstream: (id: number, modelIds: string[]) =>
    api.post<{ removed: string[] }>(`/api/admin/providers/${id}/catalog/follow-upstream`, { model_ids: modelIds }),
  batchEnable: (providerIds: number[], enabled: boolean) =>
    api.post<{ updated: number }>("/api/admin/providers/catalog/batch-enable", {
      provider_ids: providerIds,
      enabled,
    }),
};

/** A parsed `exposed [=> upstream] [@ pool]` passthrough entry. `raw` marks an
 *  entry whose text could not be split without risking an id (`@cf/...`). */
export interface PassthroughEntry {
  exposed: string;
  upstream: string;
  pool: string;
  /** The entry could not be split faithfully; `exposed` holds the whole text. */
  raw?: boolean;
}

/**
 * Splits a passthrough entry while keeping Cloudflare-style ids (`@cf/meta/…`)
 * whole: only a `=>` and a trailing ` @ pool` are treated as separators, and an
 * `@` that begins the id is never one. An entry that cannot be read faithfully
 * is returned verbatim with `raw`, never truncated.
 */
export function parsePassthroughEntry(entry: string): PassthroughEntry {
  const text = entry.trim();
  if (!text) return { exposed: "", upstream: "", pool: "" };
  // More than one arrow cannot be split into the three fields without losing
  // meaning, so it is kept verbatim and flagged rather than truncated.
  if (text.split("=>").length > 2) return { exposed: text, upstream: text, pool: "", raw: true };
  const arrow = text.indexOf("=>");
  if (arrow >= 0) {
    const exposed = text.slice(0, arrow).trim();
    let rest = text.slice(arrow + 2).trim();
    let pool = "";
    const at = rest.lastIndexOf("@");
    if (at > 0) {
      pool = rest.slice(at + 1).trim();
      rest = rest.slice(0, at).trim();
    }
    // A lone `@` (Cloudflare `@cf/meta/…`) is part of the id, not a pool marker;
    // if the pool piece looks like an id it was a false split — keep the whole.
    if (!exposed || !rest || rest.includes("=>") || pool.startsWith("cf/")) {
      return { exposed: text, upstream: text, pool: "", raw: true };
    }
    return { exposed, upstream: rest, pool };
  }
  const at = text.lastIndexOf("@");
  if (at > 0) {
    const exposed = text.slice(0, at).trim();
    const pool = text.slice(at + 1).trim();
    if (!exposed) return { exposed: text, upstream: text, pool: "", raw: true };
    // `@cf/meta/…` has no pool; a leading `@` is part of the model id. A bare
    // `@something` is ambiguous, so it too is kept verbatim rather than split.
    if (text.startsWith("@")) return { exposed: text, upstream: text, pool: "", raw: true };
    return { exposed, upstream: exposed, pool };
  }
  return { exposed: text, upstream: text, pool: "" };
}

export const CATALOG_STATE_COLORS: Record<
  CatalogState,
  "success" | "danger" | "warning" | "subtle" | "informative" | "brand"
> = {
  ok: "success",
  syncing: "informative",
  idle: "subtle",
  disabled: "subtle",
  failed: "danger",
  auth_failed: "danger",
  anomaly: "warning",
};
