import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import plugin from "../src/index";
import {
  DEFAULT_DISPLAY,
  formatModelLabel,
  VIEW_MODES,
  type DisplaySettings,
} from "../src/rpc";

const CATALOG = [
  {
    id: "deepseek-v4.1-flash",
    display_name: "DeepSeek V4.1 Flash",
    category_name: "DeepSeek",
  },
  {
    id: "oc-zen/big-pickle",
    display_name: "big-pickle",
    provider_name: "OC Zen",
  },
  {
    id: "oc-zen/cat-pt",
    display_name: "Cat PT",
    provider_name: "OC Zen",
    category_name: "Free",
  },
  { id: "plain", display_name: "Plain Model" },
  { id: "same-name", display_name: "same-name", category_name: "Misc" },
];

let gateway: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  gateway = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models")
        return Response.json({ data: CATALOG });
      if (url.pathname === "/v1/models/sync")
        return Response.json({ total: CATALOG.length });
      return new Response("not found", { status: 404 });
    },
  });
});

afterAll(() => {
  gateway.stop();
});

const on = (patch: Partial<DisplaySettings>): DisplaySettings => ({
  ...DEFAULT_DISPLAY,
  ...patch,
});

describe("formatModelLabel", () => {
  const regular = {
    id: "deepseek-v4.1-flash",
    name: "DeepSeek V4.1 Flash",
    category_name: "DeepSeek",
  };
  const provider = {
    id: "oc-zen/big-pickle",
    name: "big-pickle",
    provider_name: "OC Zen",
  };
  const both = { ...provider, category_name: "Free" };
  const bare = { id: "plain", name: "Plain Model" };
  const sameName = {
    id: "same-name",
    name: "same-name",
    category_name: "Misc",
  };

  const cases: Array<[string, any, DisplaySettings, string]> = [];
  for (const showCategory of [false, true])
    for (const showProviderCategory of [false, true]) {
      const flags = { showCategory, showProviderCategory };
      cases.push(
        [
          "regular/name",
          regular,
          on({ viewMode: "name", ...flags }),
          showCategory
            ? "[DeepSeek] DeepSeek V4.1 Flash"
            : "DeepSeek V4.1 Flash",
        ],
        [
          "regular/both",
          regular,
          on({ viewMode: "both", ...flags }),
          showCategory
            ? "[DeepSeek] DeepSeek V4.1 Flash (deepseek-v4.1-flash)"
            : "DeepSeek V4.1 Flash (deepseek-v4.1-flash)",
        ],
        ["regular/id", regular, on({ viewMode: "id", ...flags }), regular.id],
        [
          "provider/name",
          provider,
          on({ viewMode: "name", ...flags }),
          showProviderCategory ? "[OC Zen] big-pickle" : "big-pickle",
        ],
        [
          "provider/both",
          provider,
          on({ viewMode: "both", ...flags }),
          showProviderCategory
            ? "[OC Zen] big-pickle (oc-zen/big-pickle)"
            : "big-pickle (oc-zen/big-pickle)",
        ],
        [
          "provider/id",
          provider,
          on({ viewMode: "id", ...flags }),
          provider.id,
        ],
        [
          "provider+category/name",
          both,
          on({ viewMode: "name", ...flags }),
          showProviderCategory ? "[OC Zen] big-pickle" : "big-pickle",
        ],
        [
          "provider+category/both",
          both,
          on({ viewMode: "both", ...flags }),
          showProviderCategory
            ? "[OC Zen] big-pickle (oc-zen/big-pickle)"
            : "big-pickle (oc-zen/big-pickle)",
        ],
        ["bare/name", bare, on({ viewMode: "name", ...flags }), "Plain Model"],
        [
          "bare/both",
          bare,
          on({ viewMode: "both", ...flags }),
          "Plain Model (plain)",
        ],
        ["bare/id", bare, on({ viewMode: "id", ...flags }), "plain"],
        [
          "sameName/both",
          sameName,
          on({ viewMode: "both", ...flags }),
          showCategory ? "[Misc] same-name" : "same-name",
        ],
      );
    }

  it.each(cases)("%s", (_label, model, settings, expected) => {
    expect(formatModelLabel(model, settings)).toBe(expected);
  });

  it("matches the documented examples", () => {
    const withCategory = on({ viewMode: "both", showCategory: true });
    expect(formatModelLabel(regular, withCategory)).toBe(
      "[DeepSeek] DeepSeek V4.1 Flash (deepseek-v4.1-flash)",
    );
    expect(formatModelLabel(regular, on({ viewMode: "id" }))).toBe(
      "deepseek-v4.1-flash",
    );
    const withProvider = on({ viewMode: "both", showProviderCategory: true });
    expect(formatModelLabel(provider, withProvider)).toBe(
      "[OC Zen] big-pickle (oc-zen/big-pickle)",
    );
    expect(formatModelLabel(provider, on({ viewMode: "id" }))).toBe(
      "oc-zen/big-pickle",
    );
  });

  it("covers every view mode", () => {
    expect([...VIEW_MODES]).toEqual(["name", "id", "both"]);
  });
});

interface Harness {
  rpc: Record<string, (input?: any) => Promise<any>>;
  models: () => any[];
  names: () => Record<string, string>;
  sidecarPath: string;
  configPath: string;
  cleanup: () => Promise<void>;
}

const seedConfig = (path: string) =>
  writeFileSync(
    path,
    JSON.stringify(
      {
        providers: {
          voidswitch: {
            models: { plain: { name: "Hand Written" } },
          },
        },
      },
      null,
      2,
    ) + "\n",
  );

async function createHarness(
  options: { configHome?: string } = {},
): Promise<Harness> {
  const previous = {
    xdg: process.env.XDG_CONFIG_HOME,
    config: process.env.OPENCODE_CONFIG,
  };
  const configHome =
    options.configHome ?? mkdtempSync(join(tmpdir(), "vs-display-test-"));
  process.env.XDG_CONFIG_HOME = configHome;
  delete process.env.VOIDSWITCH_URL;
  delete process.env.VOIDSWITCH_TOKEN;
  const dir = join(configHome, "opencode");
  mkdirSync(dir, { recursive: true });
  const configPath = join(dir, "opencode.json");
  process.env.OPENCODE_CONFIG = configPath;
  const sidecarPath = join(dir, "voidswitch-display.json");

  const rpc: Record<string, (input?: any) => Promise<any>> = {};
  let registered: any[] = [];
  const blocks: Record<string, any> = {};

  const ctx: any = {
    options: { url: `http://127.0.0.1:${gateway.port}` },
    location: {},
    integration: {
      connection: {
        active: async () => undefined,
        resolve: async () => undefined,
      },
      transform: async (apply: any) => {
        apply({ list: () => [], method: { update() {}, remove() {} } });
        return { dispose: async () => {} };
      },
    },
    provider: {
      transform: async (apply: any) => {
        apply({
          get: (id: string) => blocks[id],
          add: (input: any) => {
            blocks[input.info.id] = input;
            registered = input.models;
          },
          update: (id: string, fn: (draft: any) => void) => {
            if (blocks[id]) fn(blocks[id]);
          },
          models: {
            set: (id: string, models: any[]) => {
              blocks[id] = { ...(blocks[id] ?? {}), models };
              registered = models;
            },
          },
        });
        return { dispose: async () => {} };
      },
    },
    command: {
      transform: async (apply: any) => {
        apply({ add() {} });
        return { dispose: async () => {} };
      },
    },
    rpc: {
      register: async (_contract: any, impl: Record<string, any>) => {
        Object.assign(rpc, impl);
      },
    },
    event: { subscribe: async function* () {} },
    session: {
      hook: async () => ({ dispose: async () => {} }),
      prompt: async () => {},
    },
    mcp: undefined,
  };

  const originalError = console.error;
  console.error = () => {};
  const cleanup = await plugin.setup(ctx);
  console.error = originalError;

  return {
    rpc,
    models: () => registered,
    names: () =>
      Object.fromEntries(
        registered.map((m: any) => [m.modelID ?? m.id, m.name]),
      ),
    sidecarPath,
    configPath,
    cleanup: async () => {
      await cleanup?.();
      if (previous.xdg === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = previous.xdg;
      if (previous.config === undefined) delete process.env.OPENCODE_CONFIG;
      else process.env.OPENCODE_CONFIG = previous.config;
    },
  };
}

const persistedNames = (path: string): Record<string, string> => {
  const models = JSON.parse(readFileSync(path, "utf8")).providers.voidswitch
    .models;
  return Object.fromEntries(
    Object.entries<any>(models).map(([id, m]) => [id, m.name]),
  );
};

let harness: Harness;
let configHome = "";

beforeEach(async () => {
  configHome = mkdtempSync(join(tmpdir(), "vs-display-test-"));
  mkdirSync(join(configHome, "opencode"), { recursive: true });
  seedConfig(join(configHome, "opencode", "opencode.json"));
  harness = await createHarness({ configHome });
});

afterEach(async () => {
  await harness.cleanup();
});

describe("displayGet", () => {
  it("defaults to name view with both switches off", async () => {
    expect(await harness.rpc.displayGet({})).toEqual({
      viewMode: "name",
      showCategory: false,
      showProviderCategory: false,
    });
  });

  it("registers plain names and writes nothing by default", async () => {
    expect(harness.names()).toEqual({
      "deepseek-v4.1-flash": "DeepSeek V4.1 Flash",
      "oc-zen/big-pickle": "big-pickle",
      "oc-zen/cat-pt": "Cat PT",
      plain: "Plain Model",
      "same-name": "same-name",
    });
    expect(() => readFileSync(harness.sidecarPath, "utf8")).toThrow();
  });
});

describe("displaySet", () => {
  it("applies a partial patch and keeps the other fields", async () => {
    const first = await harness.rpc.displaySet({ viewMode: "both" });
    expect(first).toEqual(on({ viewMode: "both" }));
    const second = await harness.rpc.displaySet({ showCategory: true });
    expect(second).toEqual(on({ viewMode: "both", showCategory: true }));
    const third = await harness.rpc.displaySet({ showProviderCategory: true });
    expect(third).toEqual({
      viewMode: "both",
      showCategory: true,
      showProviderCategory: true,
    });
    expect(await harness.rpc.displayGet({})).toEqual(third);
  });

  it("leaves settings untouched for an empty patch", async () => {
    await harness.rpc.displaySet({ viewMode: "id", showCategory: true });
    expect(await harness.rpc.displaySet({})).toEqual(
      on({ viewMode: "id", showCategory: true }),
    );
    expect(await harness.rpc.displaySet(undefined)).toEqual(
      on({ viewMode: "id", showCategory: true }),
    );
  });

  it("ignores invalid values", async () => {
    await harness.rpc.displaySet({ viewMode: "both", showCategory: true });
    const result = await harness.rpc.displaySet({
      viewMode: "nope",
      showCategory: "yes",
      showProviderCategory: 1,
    });
    expect(result).toEqual(on({ viewMode: "both", showCategory: true }));
  });

  it("persists the sidecar as JSON", async () => {
    await harness.rpc.displaySet({
      viewMode: "id",
      showCategory: true,
      showProviderCategory: true,
    });
    expect(JSON.parse(readFileSync(harness.sidecarPath, "utf8"))).toEqual({
      viewMode: "id",
      showCategory: true,
      showProviderCategory: true,
    });
  });

  it("survives a fresh plugin setup", async () => {
    await harness.rpc.displaySet({ viewMode: "both", showCategory: true });
    await harness.cleanup();
    harness = await createHarness({ configHome });
    expect(await harness.rpc.displayGet({})).toEqual(
      on({ viewMode: "both", showCategory: true }),
    );
    expect(harness.names()["deepseek-v4.1-flash"]).toBe(
      "[DeepSeek] DeepSeek V4.1 Flash (deepseek-v4.1-flash)",
    );
  });

  it("falls back to defaults for a malformed sidecar", async () => {
    await harness.cleanup();
    writeFileSync(harness.sidecarPath, "{not json");
    harness = await createHarness({ configHome });
    expect(await harness.rpc.displayGet({})).toEqual(DEFAULT_DISPLAY);

    await harness.cleanup();
    writeFileSync(
      harness.sidecarPath,
      JSON.stringify({
        viewMode: "weird",
        showCategory: true,
        showProviderCategory: "x",
      }),
    );
    harness = await createHarness({ configHome });
    expect(await harness.rpc.displayGet({})).toEqual(
      on({ showCategory: true }),
    );
  });
});

describe("registered model labels", () => {
  it("follows the settings after displaySet", async () => {
    await harness.rpc.displaySet({
      viewMode: "both",
      showCategory: true,
      showProviderCategory: true,
    });
    expect(harness.names()).toEqual({
      "deepseek-v4.1-flash":
        "[DeepSeek] DeepSeek V4.1 Flash (deepseek-v4.1-flash)",
      "oc-zen/big-pickle": "[OC Zen] big-pickle (oc-zen/big-pickle)",
      "oc-zen/cat-pt": "[OC Zen] Cat PT (oc-zen/cat-pt)",
      plain: "Plain Model (plain)",
      "same-name": "[Misc] same-name",
    });

    await harness.rpc.displaySet({ viewMode: "id" });
    expect(harness.names()).toEqual({
      "deepseek-v4.1-flash": "deepseek-v4.1-flash",
      "oc-zen/big-pickle": "oc-zen/big-pickle",
      "oc-zen/cat-pt": "oc-zen/cat-pt",
      plain: "plain",
      "same-name": "same-name",
    });

    await harness.rpc.displaySet({
      viewMode: "name",
      showCategory: false,
      showProviderCategory: true,
    });
    expect(harness.names()["deepseek-v4.1-flash"]).toBe("DeepSeek V4.1 Flash");
    expect(harness.names()["oc-zen/big-pickle"]).toBe("[OC Zen] big-pickle");
  });

  it("reapplying the same settings never nests prefixes", async () => {
    const patch = { viewMode: "both", showCategory: true };
    await harness.rpc.displaySet(patch);
    const once = harness.names();
    await harness.rpc.displaySet(patch);
    await harness.rpc.displaySet(patch);
    expect(harness.names()).toEqual(once);
    await harness.rpc.syncModels({});
    expect(harness.names()).toEqual(once);
  });
});

describe("persisted opencode.json names", () => {
  it("is left alone while the settings are default", async () => {
    await harness.rpc.syncModels({});
    const names = persistedNames(harness.configPath);
    expect(names.plain).toBe("Hand Written");
    expect(names["deepseek-v4.1-flash"]).toBe("DeepSeek V4.1 Flash");
  });

  it("is rewritten with the label once non-default", async () => {
    await harness.rpc.displaySet({ viewMode: "both", showCategory: true });
    expect(persistedNames(harness.configPath)).toEqual({
      "deepseek-v4.1-flash":
        "[DeepSeek] DeepSeek V4.1 Flash (deepseek-v4.1-flash)",
      "oc-zen/big-pickle": "big-pickle (oc-zen/big-pickle)",
      "oc-zen/cat-pt": "Cat PT (oc-zen/cat-pt)",
      plain: "Plain Model (plain)",
      "same-name": "[Misc] same-name",
    });
  });

  it("does not feed back: applying twice or syncing gives the same file", async () => {
    await harness.rpc.displaySet({ viewMode: "both", showCategory: true });
    const once = readFileSync(harness.configPath, "utf8");
    await harness.rpc.displaySet({ viewMode: "both", showCategory: true });
    expect(readFileSync(harness.configPath, "utf8")).toBe(once);
    await harness.rpc.syncModels({});
    await harness.rpc.syncModels({});
    expect(readFileSync(harness.configPath, "utf8")).toBe(once);
  });

  it("follows later changes without leftovers from the earlier label", async () => {
    await harness.rpc.displaySet({ viewMode: "both", showCategory: true });
    await harness.rpc.displaySet({ viewMode: "id" });
    expect(persistedNames(harness.configPath)["deepseek-v4.1-flash"]).toBe(
      "deepseek-v4.1-flash",
    );
    await harness.rpc.displaySet({ viewMode: "name", showCategory: true });
    expect(persistedNames(harness.configPath)["deepseek-v4.1-flash"]).toBe(
      "[DeepSeek] DeepSeek V4.1 Flash",
    );
  });

  it("returns to the plain names when the settings are reset", async () => {
    await harness.rpc.displaySet({ viewMode: "both", showCategory: true });
    await harness.rpc.displaySet({
      viewMode: "name",
      showCategory: false,
      showProviderCategory: false,
    });
    const names = persistedNames(harness.configPath);
    expect(names["deepseek-v4.1-flash"]).toBe("DeepSeek V4.1 Flash");
    expect(names["oc-zen/big-pickle"]).toBe("big-pickle");
    expect(names.plain).toBe("Plain Model");
  });

  it("keeps a hand-written name once the settings are default again", async () => {
    await harness.cleanup();
    writeFileSync(
      harness.configPath,
      JSON.stringify({
        providers: {
          voidswitch: { models: { "same-name": { name: "My Custom Name" } } },
        },
      }),
    );
    harness = await createHarness({ configHome });
    await harness.rpc.syncModels({});
    expect(persistedNames(harness.configPath)["same-name"]).toBe(
      "My Custom Name",
    );
  });
});
