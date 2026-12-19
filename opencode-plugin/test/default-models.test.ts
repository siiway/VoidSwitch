import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import plugin from "../src/index";
import type { DefaultModelConflict, SyncResult } from "../src/rpc";

mock.module("@opencode/plugin/tui", () => ({ Plugin: { define: (value: unknown) => value } }));
const { default: tui } = await import("../src/tui");

type RpcMethod = (input: any) => Promise<any>;
const ENV_KEYS = ["XDG_CONFIG_HOME", "OPENCODE_CONFIG", "VOIDSWITCH_URL", "VOIDSWITCH_TOKEN"];
let previousEnv: Record<string, string | undefined>;
let configPath: string;
let decisionPath: string;
let configHome: string;
let gateway: ReturnType<typeof Bun.serve>;
let defaults: Record<string, unknown>;
let syncStatus: number;
let requests: Array<{ path: string; method: string }>;
let rpc: Record<string, RpcMethod>;
let cleanup: (() => void) | undefined;

function readConfig() {
  return JSON.parse(readFileSync(configPath, "utf8"));
}

function writeConfig(patch: Record<string, unknown> = {}) {
  writeFileSync(configPath, JSON.stringify({ providers: { voidswitch: {} }, ...patch }, null, 2));
}

async function startServerPlugin() {
  const context: any = {
    options: { url: gateway.url.origin },
    location: {},
    integration: {
      connection: { active: async () => undefined, resolve: async () => undefined },
      transform: async (apply: any) => {
        apply({ list: () => [], method: { update() {}, remove() {} } });
      },
    },
    provider: {
      transform: async (apply: any) => {
        apply({ get: () => undefined, add() {}, models: { set() {} } });
      },
      reload: async () => {},
    },
    command: { transform: async (apply: any) => apply({ add() {} }) },
    rpc: { register: async (_contract: unknown, methods: Record<string, RpcMethod>) => Object.assign(rpc, methods) },
    event: { subscribe: async function* () {} },
    session: { hook: async () => {}, prompt: async () => { throw new Error("Must not submit a session prompt"); } },
    mcp: { transform: async () => {}, reload: async () => {} },
  };
  cleanup = await plugin.setup(context);
}

beforeEach(async () => {
  previousEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  configHome = mkdtempSync("/tmp/opencode/vs-default-models-");
  mkdirSync(join(configHome, "opencode"));
  configPath = join(configHome, "opencode", "opencode.json");
  decisionPath = join(configHome, "opencode", "voidswitch-default-models.json");
  process.env.XDG_CONFIG_HOME = configHome;
  process.env.OPENCODE_CONFIG = configPath;
  delete process.env.VOIDSWITCH_URL;
  delete process.env.VOIDSWITCH_TOKEN;
  defaults = { opencode_default_model: "recommended", opencode_small_model: "small" };
  syncStatus = 200;
  requests = [];
  rpc = {};
  gateway = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      requests.push({ path, method: request.method });
      if (path === "/v1/models") return Response.json({ data: [{ id: "recommended" }, { id: "small" }] });
      if (path === "/v1/models/sync") return Response.json({ total: 2, ...defaults }, { status: syncStatus });
      return new Response("Unexpected request", { status: 404 });
    },
  });
  writeConfig({ model: "other/local", small_model: "other/fast", instructions: ["keep.md"] });
  await startServerPlugin();
});

afterEach(async () => {
  cleanup?.();
  cleanup = undefined;
  await gateway.stop(true);
  for (const key of ENV_KEYS) {
    if (previousEnv[key] === undefined) delete process.env[key];
    else process.env[key] = previousEnv[key];
  }
});

async function sync(): Promise<SyncResult> {
  return rpc.syncModels({});
}

async function conflicts(): Promise<DefaultModelConflict[]> {
  const result = await sync();
  expect(result.ok).toBe(true);
  expect(result.conflicts).toHaveLength(2);
  return result.conflicts!;
}

describe("V2 model recommendation RPC", () => {
  it("syncs through the gateway without replacing local selectors", async () => {
    const result = await conflicts();
    expect(result.map(({ key }) => key)).toEqual(["model", "small_model"]);
    expect(result[0]).toMatchObject({ current: "other/local", recommended: "voidswitch/recommended" });
    expect(readConfig()).toMatchObject({ model: "other/local", small_model: "other/fast", instructions: ["keep.md"] });
    expect(Object.keys(readConfig().providers.voidswitch.models)).toEqual(["recommended", "small"]);
    expect(requests).toContainEqual({ path: "/v1/models/sync", method: "POST" });
    expect(existsSync(decisionPath)).toBe(false);
  });

  it("accepts each selector independently and rejects replay", async () => {
    const [model, small] = await conflicts();
    expect((await rpc.defaultModelDecide({ id: model.id, choice: "use" })).ok).toBe(true);
    expect(readConfig()).toMatchObject({ model: "voidswitch/recommended", small_model: "other/fast" });
    expect((await rpc.defaultModelDecide({ id: small.id, choice: "use" })).ok).toBe(true);
    expect(readConfig().small_model).toBe("voidswitch/small");
    expect((await rpc.defaultModelDecide({ id: model.id, choice: "use" })).ok).toBe(false);
    expect(Object.values(JSON.parse(readFileSync(decisionPath, "utf8")))).toEqual(["use", "use"]);
    expect(statSync(decisionPath).mode & 0o777).toBe(0o600);
    expect((await sync()).conflicts).toEqual([]);
  });

  it("deduplicates rejection across sync and plugin reload, but asks for changed recommendations", async () => {
    for (const conflict of await conflicts()) {
      expect((await rpc.defaultModelDecide({ id: conflict.id, choice: "keep" })).ok).toBe(true);
    }
    expect((await sync()).conflicts).toEqual([]);
    cleanup?.();
    await startServerPlugin();
    expect((await sync()).conflicts).toEqual([]);
    expect(readConfig()).toMatchObject({ model: "other/local", small_model: "other/fast" });
    defaults.opencode_default_model = "new-recommendation";
    const next = await sync();
    expect(next.conflicts).toHaveLength(1);
    expect(next.conflicts![0].recommended).toBe("voidswitch/new-recommendation");
  });

  it.each(["use", "keep"])("does not apply stale %s after a local edit", async (choice) => {
    const [conflict] = await conflicts();
    const config = readConfig();
    config.model = "other/edited";
    writeFileSync(configPath, JSON.stringify(config));
    const result = await rpc.defaultModelDecide({ id: conflict.id, choice });
    expect(result.ok).toBe(false);
    expect(result.note).toContain("Local model changed");
    expect(readConfig().model).toBe("other/edited");
    expect(existsSync(decisionPath)).toBe(false);
  });

  it("rejects stale choices after the active config changes", async () => {
    const [conflict] = await conflicts();
    const originalPath = configPath;
    const original = readFileSync(originalPath, "utf8");
    const alternatePath = join(configHome, "alternate.json");
    writeFileSync(alternatePath, JSON.stringify({ model: "other/alternate" }));
    process.env.OPENCODE_CONFIG = alternatePath;
    const result = await rpc.defaultModelDecide({ id: conflict.id, choice: "use" });
    expect(result.ok).toBe(false);
    expect(result.note).toContain("Configuration or gateway changed");
    expect(readFileSync(originalPath, "utf8")).toBe(original);
    expect(JSON.parse(readFileSync(alternatePath, "utf8")).model).toBe("other/alternate");
  });

  it("invalidates old pending IDs when a new recommendation is synced", async () => {
    const [old] = await conflicts();
    defaults.opencode_default_model = "replacement";
    await sync();
    expect((await rpc.defaultModelDecide({ id: old.id, choice: "use" })).ok).toBe(false);
    expect(readConfig().model).toBe("other/local");
  });

  it("invalidates pending IDs even when the next sync fails", async () => {
    const [old] = await conflicts();
    syncStatus = 503;
    expect((await sync()).ok).toBe(false);
    expect((await rpc.defaultModelDecide({ id: old.id, choice: "use" })).ok).toBe(false);
    expect(readConfig().model).toBe("other/local");
  });

  it("rejects a valid pending ID with an unsupported choice", async () => {
    const [conflict] = await conflicts();
    expect((await rpc.defaultModelDecide({ id: conflict.id, choice: "accept" })).ok).toBe(false);
    expect(readConfig().model).toBe("other/local");
    expect(existsSync(decisionPath)).toBe(false);
    expect((await rpc.defaultModelDecide({ id: conflict.id, choice: "keep" })).ok).toBe(true);
  });

  it("does not overwrite malformed configuration after a decision was opened", async () => {
    const [conflict] = await conflicts();
    writeFileSync(configPath, "{broken");
    const result = await rpc.defaultModelDecide({ id: conflict.id, choice: "use" });
    expect(result.ok).toBe(false);
    expect(result.note).toContain("Could not save model choice");
    expect(readFileSync(configPath, "utf8")).toBe("{broken");
    expect(existsSync(decisionPath)).toBe(false);
  });

  it("expires a pending decision when the gateway changes", async () => {
    const [conflict] = await conflicts();
    expect((await rpc.setGateway({ url: `${gateway.url.origin}/alternate` })).ok).toBe(false);
    expect((await rpc.defaultModelDecide({ id: conflict.id, choice: "use" })).ok).toBe(false);
    expect(readConfig().model).toBe("other/local");
  });

  it("fills empty selectors without requiring a decision", async () => {
    writeConfig({ model: "", small_model: null });
    expect((await sync()).conflicts).toEqual([]);
    expect(readConfig()).toMatchObject({ model: "voidswitch/recommended", small_model: "voidswitch/small" });
  });

  it.each([undefined, {}, { id: "missing", choice: "use" }, { id: 42, choice: "keep" }])("rejects invalid decisions without writes: %j", async (input) => {
    const before = readFileSync(configPath, "utf8");
    expect((await rpc.defaultModelDecide(input)).ok).toBe(false);
    expect(readFileSync(configPath, "utf8")).toBe(before);
    expect(existsSync(decisionPath)).toBe(false);
  });

  it("does not create conflicts or change config when sync fails", async () => {
    syncStatus = 503;
    const before = readFileSync(configPath, "utf8");
    expect((await sync()).ok).toBe(false);
    expect(readFileSync(configPath, "utf8")).toBe(before);
    expect(existsSync(decisionPath)).toBe(false);
  });
});

async function runTui(choices: Array<"use" | "keep" | undefined>, options: { hasMenu?: boolean; beforeChoice?: () => void; methods?: Record<string, RpcMethod> } = {}) {
  const dialogs: any[] = [];
  const toasts: any[] = [];
  const decisions: any[] = [];
  let commands: Array<{ id: string; run: () => Promise<void> }> = [];
  const methods = options.methods ?? rpc;
  const context: any = {
    client: { rpc: () => ({
      ...methods,
      defaultModelDecide: async (input: unknown) => {
        decisions.push(input);
        return methods.defaultModelDecide(input);
      },
    }) },
    ui: {
      toast: { show: (toast: unknown) => toasts.push(toast) },
      dialog: options.hasMenu === false ? {} : {
        select: async (dialog: unknown) => {
          dialogs.push(dialog);
          options.beforeChoice?.();
          return choices.shift();
        },
      },
    },
    keymap: { layer: (factory: () => { commands: typeof commands }) => { commands = factory().commands; } },
  };
  await tui.setup(context);
  const command = commands.find(({ id }) => id === "voidswitch.syncModels");
  expect(command).toBeDefined();
  await command!.run();
  return { dialogs, toasts, decisions };
}

describe("TUI native default-model selection", () => {
  it("routes native use/keep choices to real server RPC without a session prompt", async () => {
    const result = await runTui(["use", "keep"]);
    expect(result.dialogs).toHaveLength(2);
    expect(result.dialogs[0]).toMatchObject({ current: "keep", options: [
      { value: "keep", description: "other/local" },
      { value: "use", description: "voidswitch/recommended" },
    ] });
    expect(result.decisions.map(({ choice }) => choice)).toEqual(["use", "keep"]);
    expect(readConfig()).toMatchObject({ model: "voidswitch/recommended", small_model: "other/fast" });
    expect((await sync()).conflicts).toEqual([]);
  });

  it("Esc leaves both selectors unchanged and permits a future prompt", async () => {
    const result = await runTui([undefined]);
    expect(result.dialogs).toHaveLength(1);
    expect(result.decisions).toEqual([]);
    expect(readConfig()).toMatchObject({ model: "other/local", small_model: "other/fast" });
    expect(existsSync(decisionPath)).toBe(false);
    expect((await sync()).conflicts).toHaveLength(2);
  });

  it("stops on a stale selection and reports an error", async () => {
    const result = await runTui(["use", "use"], { beforeChoice: () => {
      const config = readConfig();
      config.model = "other/concurrent-edit";
      writeFileSync(configPath, JSON.stringify(config));
    } });
    expect(result.dialogs).toHaveLength(1);
    expect(result.decisions).toHaveLength(1);
    expect(result.toasts.at(-1)).toMatchObject({ variant: "error" });
    expect(readConfig()).toMatchObject({ model: "other/concurrent-edit", small_model: "other/fast" });
  });

  it("does not decide when native menus are unavailable", async () => {
    const result = await runTui([], { hasMenu: false });
    expect(result.decisions).toEqual([]);
    expect(existsSync(decisionPath)).toBe(false);
  });

  it("does not open the selector after a failed sync", async () => {
    syncStatus = 503;
    const result = await runTui(["use"]);
    expect(result.dialogs).toEqual([]);
    expect(result.toasts.at(-1)).toMatchObject({ variant: "error" });
  });

  it("reports RPC exceptions without submitting a prompt", async () => {
    const result = await runTui([], { methods: {
      syncModels: async () => { throw new Error("isolated RPC failure"); },
    } });
    expect(result.dialogs).toEqual([]);
    expect(result.toasts.at(-1)).toMatchObject({ variant: "error", message: expect.stringContaining("isolated RPC failure") });
  });
});
