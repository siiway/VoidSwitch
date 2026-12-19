/**
 * VoidSwitch plugin RPC contract — the typed surface the TUI part calls to
 * drive the server part without touching a session. Schemas are JSON Schema
 * (dependency-free); values arrive as `unknown`, so callers narrow locally.
 *
 * The retry helpers at the bottom also live here: the installer only ships
 * index.ts / rpc.ts / tui.ts into the plugin directory, so a separate module
 * would break an installed plugin, and these are RPC-level concerns anyway.
 */
import { Rpc } from "@opencode/plugin/rpc";

/** Result of a catalog refresh: `ok` false carries the failure note verbatim. */
export interface SyncResult {
  ok: boolean;
  note: string;
  conflicts?: DefaultModelConflict[];
}

export interface DefaultModelConflict {
  id: string;
  key: "model" | "small_model";
  current: string;
  recommended: string;
}

/** The gateway the server part resolves to, plus why (`option`|`env`|`config`|`install`|`default`). */
export interface GatewayInfo {
  url: string;
  source: string;
}

/** The MCP server as the palette needs it; the raw key never crosses the RPC. */
export interface McpStatusInfo {
  /** Server name registered with OpenCode. */
  name: string;
  /** Whether this OpenCode build can register MCP servers at all. */
  supported: boolean;
  installed: boolean;
  enabled: boolean;
  url: string;
  /** The gateway's own fingerprint (`vsapi-ab12cd…wxyz`), empty when unset. */
  prefix: string;
}

/** How the model picker labels a model: its name, its id, or both. */
export type ViewMode = "name" | "id" | "both";

export const VIEW_MODES: readonly ViewMode[] = ["name", "id", "both"];

/**
 * Picker labelling. The two category switches only apply while the name is
 * shown; an id-only label carries nothing else.
 */
export interface DisplaySettings {
  viewMode: ViewMode;
  /** Prefix a regular model with its category: `[DeepSeek] …`. */
  showCategory: boolean;
  /** Prefix a provider (passthrough) model with its provider: `[OC Zen] …`. */
  showProviderCategory: boolean;
}

export const DEFAULT_DISPLAY: DisplaySettings = {
  viewMode: "name",
  showCategory: false,
  showProviderCategory: false,
};

/** The label for one model; `name` is the already-resolved display name. */
export const formatModelLabel = (
  model: {
    id: string;
    name: string;
    category_name?: string;
    provider_name?: string;
  },
  settings: DisplaySettings,
): string => {
  if (settings.viewMode === "id") return model.id;
  const tag = model.provider_name
    ? settings.showProviderCategory
      ? model.provider_name
      : ""
    : settings.showCategory
      ? (model.category_name ?? "")
      : "";
  const head = tag ? `[${tag}] ` : "";
  if (settings.viewMode === "name" || model.name === model.id)
    return `${head}${model.name}`;
  return `${head}${model.name} (${model.id})`;
};

const DISPLAY_SCHEMA = {
  type: "object",
  properties: {
    viewMode: { type: "string", enum: ["name", "id", "both"] },
    showCategory: { type: "boolean" },
    showProviderCategory: { type: "boolean" },
  },
  additionalProperties: false,
} as const;

export const VoidSwitchRpc = Rpc.define({
  id: "voidswitch",
  methods: {
    /** Refresh the model catalog from the gateway and persist it. */
    syncModels: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          note: { type: "string" },
          conflicts: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                key: { type: "string", enum: ["model", "small_model"] },
                current: { type: "string" },
                recommended: { type: "string" },
              },
              required: ["id", "key", "current", "recommended"],
              additionalProperties: false,
            },
          },
        },
        required: ["ok", "note"],
        additionalProperties: false,
      },
    },
    defaultModelDecide: {
      input: {
        type: "object",
        properties: {
          id: { type: "string" },
          choice: { type: "string", enum: ["keep", "use"] },
        },
        required: ["id", "choice"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { ok: { type: "boolean" }, note: { type: "string" } },
        required: ["ok", "note"],
        additionalProperties: false,
      },
    },
    /** The picker labelling settings currently in effect. */
    displayGet: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        ...DISPLAY_SCHEMA,
        required: ["viewMode", "showCategory", "showProviderCategory"],
      },
    },
    /** Change picker labelling (only the given fields) and re-register the models. */
    displaySet: {
      input: DISPLAY_SCHEMA,
      output: {
        ...DISPLAY_SCHEMA,
        required: ["viewMode", "showCategory", "showProviderCategory"],
      },
    },
    /** The gateway currently in use and where it came from. */
    gateway: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        type: "object",
        properties: { url: { type: "string" }, source: { type: "string" } },
        required: ["url", "source"],
        additionalProperties: false,
      },
    },
    /** Point the plugin at another gateway (empty resets to the default). */
    setGateway: {
      input: {
        type: "object",
        properties: { url: { type: "string" } },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { ok: { type: "boolean" }, note: { type: "string" } },
        required: ["ok", "note"],
        additionalProperties: false,
      },
    },
    /** Whether the management MCP server is installed, enabled and where it points. */
    mcpStatus: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        type: "object",
        properties: {
          name: { type: "string" },
          supported: { type: "boolean" },
          installed: { type: "boolean" },
          enabled: { type: "boolean" },
          url: { type: "string" },
          prefix: { type: "string" },
        },
        required: [
          "name",
          "supported",
          "installed",
          "enabled",
          "url",
          "prefix",
        ],
        additionalProperties: false,
      },
    },
    /** Install or re-key the MCP server (empty key keeps the stored one). */
    mcpSetup: {
      input: {
        type: "object",
        properties: { key: { type: "string" } },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { ok: { type: "boolean" }, note: { type: "string" } },
        required: ["ok", "note"],
        additionalProperties: false,
      },
    },
    /** Enable the installed MCP server. */
    mcpEnable: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        type: "object",
        properties: { ok: { type: "boolean" }, note: { type: "string" } },
        required: ["ok", "note"],
        additionalProperties: false,
      },
    },
    /** Disable the installed MCP server without forgetting its key. */
    mcpDisable: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        type: "object",
        properties: { ok: { type: "boolean" }, note: { type: "string" } },
        required: ["ok", "note"],
        additionalProperties: false,
      },
    },
    /** Remove the MCP server and delete the stored key. */
    mcpUninstall: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        type: "object",
        properties: { ok: { type: "boolean" }, note: { type: "string" } },
        required: ["ok", "note"],
        additionalProperties: false,
      },
    },
  },
  events: {},
});

// --------------------------------------------------------------------------- //
// RPC call helpers (shared by the TUI part; retried calls must be idempotent)
// --------------------------------------------------------------------------- //

/**
 * Turn an RPC failure into readable text. The client rejects with a plain
 * `{ type, message }` record instead of an `Error`, which used to render as
 * `[object Object]` in a toast. The record's own message is already specific
 * ("RPC is unavailable: voidswitch"), so it wins over the bare type.
 */
export const describeRpcError = (e: unknown): string => {
  if (e instanceof Error) return e.message;
  if (typeof e === "object" && e !== null) {
    const { type, message } = e as { type?: unknown; message?: unknown };
    if (typeof message === "string" && message) return message;
    if (typeof type === "string" && type) return type;
    const json = ((): string | undefined => {
      try {
        const out: unknown = JSON.stringify(e);
        return typeof out === "string" ? out : undefined;
      } catch {
        return undefined;
      }
    })();
    if (json) return json;
    try {
      return String(e);
    } catch {
      return "unknown error";
    }
  }
  return String(e);
};

/**
 * The palette can fire before the server part registered its RPC surface:
 * OpenCode loads the parts lazily and `setup` registers it last, so the call
 * returns `rpc.unavailable` until that finishes. It clears on its own within a
 * second or two, so retry briefly instead of failing at once. The sum bounds how
 * long a palette command can wait before reporting the failure.
 */
export const RPC_RETRY_DELAYS_MS = [250, 500, 1000, 2000] as const;

/** Palette commands that open a dialog right away retry less before the prompt. */
export const DIALOG_RETRY_DELAYS_MS = [250, 500] as const;

/** `rpc.unavailable` means "not registered yet", so nothing was executed. */
export const isRpcUnavailable = (e: unknown): boolean =>
  typeof e === "object" &&
  e !== null &&
  (e as { type?: unknown }).type === "rpc.unavailable";

const waitFor = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Run one RPC call, retrying only while the server part is still booting: one
 * immediate attempt, then one per delay, so `delays.length + 1` attempts in
 * total; the last boot failure is rethrown unchanged. Callers pass a thunk so
 * every attempt is a fresh request, and the method must be safe to run twice.
 */
export const callRpc = async <T>(
  run: () => Promise<T>,
  delays: readonly number[] = RPC_RETRY_DELAYS_MS,
): Promise<T> => {
  let lastError: unknown;
  for (const delay of [0, ...delays]) {
    if (delay) await waitFor(delay);
    try {
      return await run();
    } catch (e) {
      if (!isRpcUnavailable(e)) throw e;
      lastError = e;
    }
  }
  throw lastError;
};
