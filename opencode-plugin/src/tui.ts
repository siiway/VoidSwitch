/**
 * VoidSwitch TUI part — palette commands (Ctrl+P) that drive the server part
 * over RPC. They never submit a session message, unlike the slash-command
 * pipeline, whose invocations are durable user prompts by design.
 */
import { Plugin } from "@opencode/plugin/tui";
import {
  callRpc,
  describeRpcError,
  DIALOG_RETRY_DELAYS_MS,
  DisplaySettings,
  GatewayInfo,
  McpStatusInfo,
  SyncResult,
  ViewMode,
  VIEW_MODES,
  VoidSwitchRpc,
} from "./rpc";

type ToastVariant = "info" | "success" | "warning" | "error";

/** The four management actions offered for the MCP server. */
type McpAction = "setup" | "enable" | "disable" | "uninstall";

/** OpenCode's MCP connection states, in palette wording. */
const MCP_STATE_LABEL: Record<string, string> = {
  connected: "connected",
  pending: "connecting…",
  disabled: "disabled",
  failed: "failed",
  needs_auth: "needs sign-in",
};

/** The three picker labelling modes, in palette wording. */
const VIEW_MODE_LABEL: Record<ViewMode, string> = {
  name: "Model name",
  id: "Model ID",
  both: "Model name and ID",
};

type DisplayChoice = "viewMode" | "showCategory" | "showProviderCategory";

export default Plugin.define({
  id: "voidswitch-tui",
  async setup(context) {
    const rpc = context.client.rpc(VoidSwitchRpc);

    const toast = (message: string, variant: ToastVariant) =>
      context.ui.toast.show({
        title: "VoidSwitch",
        message,
        variant,
        duration: 6000,
      });

    /**
     * Second-level menus arrived after the first 2.x builds. Without them the
     * palette exposes setup and uninstall as two standalone commands.
     */
    const hasMenu = typeof context.ui.dialog.select === "function";

    /** The live connection state OpenCode reports for our server. */
    const connectionState = async (name: string): Promise<string> => {
      try {
        await context.data.location.mcp.server.sync(context.location);
        const server = (
          context.data.location.mcp.server.list(context.location) ?? []
        ).find((s) => s.name === name);
        if (!server) return "";
        return MCP_STATE_LABEL[server.status.status] ?? server.status.status;
      } catch {
        return "";
      }
    };

    /**
     * Short successes go to a toast; failures and multi-line output (diagnostics
     * with request/status/body) need a dialog the user can actually read.
     */
    const report = async (note: string, ok: boolean): Promise<void> => {
      if (ok && !note.includes("\n")) {
        toast(note, "success");
        return;
      }
      await context.ui.dialog.alert({
        title: ok ? "VoidSwitch" : "VoidSwitch — action failed",
        message: note,
      });
    };

    /** Drive one management action and report the server part's own wording. */
    const runMcp = async (action: McpAction, key = ""): Promise<void> => {
      try {
        const request = () =>
          action === "setup"
            ? rpc.mcpSetup({ key })
            : action === "enable"
              ? rpc.mcpEnable({})
              : action === "disable"
                ? rpc.mcpDisable({})
                : rpc.mcpUninstall({});
        const result = (await callRpc(request)) as SyncResult;
        await report(result.note, result.ok);
      } catch (e) {
        toast(
          `couldn't reach the OpenCode server: ${describeRpcError(e)}`,
          "error",
        );
      }
    };

    const setupMcp = async (): Promise<void> => {
      const raw = await context.ui.dialog.prompt({
        title: "VoidSwitch platform API key",
        description:
          "Paste a vsapi-… platform API key (staff only). Leave empty to keep the stored key.",
        placeholder: "vsapi-…",
      });
      if (raw === undefined) return;
      await runMcp("setup", raw);
    };

    const uninstallMcp = async (): Promise<void> => {
      const confirmed = await context.ui.dialog.confirm({
        title: "Remove the VoidSwitch MCP server?",
        message:
          "The server is removed and the stored vsapi-… key is deleted from this machine. The key itself stays valid in the dashboard.",
        label: { confirm: "Uninstall", cancel: "Cancel" },
      });
      if (!confirmed) return;
      await runMcp("uninstall");
    };

    /** The menu: every action stays listed, the unusable ones greyed out. */
    const configureMcp = async (): Promise<void> => {
      let status: McpStatusInfo;
      try {
        status = (await callRpc(
          () => rpc.mcpStatus({}),
          DIALOG_RETRY_DELAYS_MS,
        )) as McpStatusInfo;
      } catch (e) {
        toast(
          `couldn't reach the OpenCode server: ${describeRpcError(e)}`,
          "error",
        );
        return;
      }
      const live = await connectionState(status.name);
      const suffix = live ? ` · ${live}` : "";
      const unsupported =
        "this OpenCode build cannot register MCP servers — upgrade to 2.3 or newer";
      const selected = await context.ui.dialog.select<McpAction>({
        title: "VoidSwitch MCP server",
        options: [
          {
            title: status.installed ? "Setup / re-configure" : "Setup",
            value: "setup",
            disabled: !status.supported,
            description: !status.supported
              ? unsupported
              : status.installed
                ? `${status.prefix}${suffix} · ${status.url}`
                : `paste a vsapi-… platform API key · ${status.url}`,
          },
          {
            title: "Enable",
            value: "enable",
            disabled: !status.supported || !status.installed || status.enabled,
            description: !status.supported
              ? unsupported
              : !status.installed
                ? "install the server first"
                : status.enabled
                  ? "already enabled"
                  : "turn the server on",
          },
          {
            title: "Disable",
            value: "disable",
            disabled: !status.supported || !status.installed || !status.enabled,
            description: !status.supported
              ? unsupported
              : !status.installed
                ? "install the server first"
                : status.enabled
                  ? "turn the server off (the key is kept)"
                  : "already disabled",
          },
          {
            title: "Uninstall",
            value: "uninstall",
            disabled: !status.installed,
            description: !status.installed
              ? "nothing installed"
              : "remove the server and delete the stored key",
          },
        ],
      });
      if (selected === undefined) return;
      if (selected === "setup") return setupMcp();
      if (selected === "uninstall") return uninstallMcp();
      await runMcp(selected);
    };

    /**
     * Drop the TUI's cached model/provider lists and re-sync them, so a
     * catalog sync or display-settings change is visible in the model picker
     * immediately instead of after a reload. Older builds may not expose the
     * location collections; fall back to the server-side reload alone.
     */
    const refreshModelCaches = async (): Promise<void> => {
      try {
        const collection = context.data?.location;
        if (!collection) return;
        for (const domain of [collection.model, collection.provider]) {
          if (!domain) continue;
          domain.invalidate(context.location);
          await domain.sync(context.location);
        }
      } catch {
        // The server already reloaded its registry; a cache miss is harmless.
      }
    };

    /** Apply a labelling change; returns the settings now in effect. */
    const changeDisplay = async (
      patch: Partial<DisplaySettings>,
    ): Promise<DisplaySettings | undefined> => {
      try {
        const next = (await callRpc(
          () => rpc.displaySet(patch),
        )) as DisplaySettings;
        await refreshModelCaches();
        return next;
      } catch (e) {
        toast(
          `couldn't reach the OpenCode server: ${describeRpcError(e)}`,
          "error",
        );
        return undefined;
      }
    };

    const pickViewMode = async (
      current: ViewMode,
    ): Promise<DisplaySettings | undefined> => {
      const mode = await context.ui.dialog.select<ViewMode>({
        title: "Model list view mode",
        options: VIEW_MODES.map((value) => ({
          title: VIEW_MODE_LABEL[value],
          value,
          description: value === current ? "current" : undefined,
        })),
      });
      return mode === undefined ? undefined : changeDisplay({ viewMode: mode });
    };

    /** The menu reopens after every change until it is dismissed. */
    const configureDisplay = async (): Promise<void> => {
      let settings: DisplaySettings;
      try {
        settings = (await callRpc(() => rpc.displayGet({}))) as DisplaySettings;
      } catch (e) {
        toast(
          `couldn't reach the OpenCode server: ${describeRpcError(e)}`,
          "error",
        );
        return;
      }
      for (;;) {
        const options: Array<{
          title: string;
          value: DisplayChoice;
          description: string;
        }> = [
          {
            title: "View mode",
            value: "viewMode",
            description: VIEW_MODE_LABEL[settings.viewMode],
          },
        ];
        if (settings.viewMode !== "id")
          options.push(
            {
              title: "Show category",
              value: "showCategory",
              description: settings.showCategory ? "on" : "off",
            },
            {
              title: "Show provider category",
              value: "showProviderCategory",
              description: settings.showProviderCategory ? "on" : "off",
            },
          );
        const choice = await context.ui.dialog.select<DisplayChoice>({
          title: "VoidSwitch model list view",
          options,
        });
        if (choice === undefined) return;
        const next =
          choice === "viewMode"
            ? await pickViewMode(settings.viewMode)
            : await changeDisplay({ [choice]: !settings[choice] });
        if (next === undefined && choice !== "viewMode") return;
        if (next) settings = next;
      }
    };

    /** Palette entries for the server: one menu, or setup / uninstall apart. */
    const mcpCommands: Array<{
      id: string;
      title: string;
      group: string;
      palette: true;
      run: () => Promise<void>;
    }> = hasMenu
      ? [
          {
            id: "voidswitch.configureMcp",
            title: "VoidSwitch: configure mcp server",
            group: "VoidSwitch",
            palette: true,
            run: async () => {
              await configureMcp();
            },
          },
        ]
      : [
          {
            id: "voidswitch.setupMcp",
            title: "VoidSwitch: setup mcp server",
            group: "VoidSwitch",
            palette: true,
            run: async () => {
              await setupMcp();
            },
          },
          {
            id: "voidswitch.uninstallMcp",
            title: "VoidSwitch: uninstall mcp server",
            group: "VoidSwitch",
            palette: true,
            run: async () => {
              await uninstallMcp();
            },
          },
        ];

    context.keymap.layer(() => ({
      mode: "global",
      priority: 10,
      commands: [
        {
          id: "voidswitch.syncModels",
          title: "VoidSwitch: sync models",
          group: "VoidSwitch",
          palette: true,
          suggested: true,
          async run() {
            try {
              const result = (await callRpc(() =>
                rpc.syncModels({}),
              )) as SyncResult;
              if (result.ok) await refreshModelCaches();
              toast(result.note, result.ok ? "success" : "error");
              if (!result.ok || !hasMenu) return;
              for (const conflict of result.conflicts ?? []) {
                const choice = await context.ui.dialog.select<"keep" | "use">({
                  title: `VoidSwitch: ${conflict.key}`,
                  current: "keep",
                  options: [
                    {
                      title: "Keep local model",
                      value: "keep",
                      description: conflict.current,
                    },
                    {
                      title: "Use gateway recommendation",
                      value: "use",
                      description: conflict.recommended,
                    },
                  ],
                });
                if (choice === undefined) return;
                const saved = (await callRpc(() =>
                  rpc.defaultModelDecide({ id: conflict.id, choice }),
                )) as SyncResult;
                toast(saved.note, saved.ok ? "success" : "error");
                if (!saved.ok) return;
              }
            } catch (e) {
              toast(
                `couldn't reach the OpenCode server: ${describeRpcError(e)}`,
                "error",
              );
            }
          },
        },
        {
          id: "voidswitch.setGateway",
          title: "VoidSwitch: set gateway URL",
          group: "VoidSwitch",
          palette: true,
          async run() {
            let current = "";
            try {
              const info = (await callRpc(
                () => rpc.gateway({}),
                DIALOG_RETRY_DELAYS_MS,
              )) as GatewayInfo;
              current = info.url;
            } catch {
              // The server part may not be configured yet; start blank.
            }
            const raw = await context.ui.dialog.prompt({
              title: "VoidSwitch gateway URL",
              description:
                "Empty resets to the default (install-baked or the public instance).",
              placeholder: current || "https://voidswitch.siiway.org",
              value: current,
            });
            if (raw === undefined) return;
            try {
              const result = (await callRpc(() =>
                rpc.setGateway({
                  url: raw.trim(),
                }),
              )) as SyncResult;
              if (result.ok) await refreshModelCaches();
              toast(result.note, result.ok ? "success" : "error");
            } catch (e) {
              toast(
                `couldn't reach the OpenCode server: ${describeRpcError(e)}`,
                "error",
              );
            }
          },
        },
        {
          id: "voidswitch.modelListView",
          title: "VoidSwitch: model list view settings",
          group: "VoidSwitch",
          palette: true,
          async run() {
            if (hasMenu) {
              await configureDisplay();
              return;
            }
            let current: DisplaySettings;
            try {
              current = (await callRpc(() =>
                rpc.displayGet({}),
              )) as DisplaySettings;
            } catch (e) {
              toast(
                `couldn't reach the OpenCode server: ${describeRpcError(e)}`,
                "error",
              );
              return;
            }
            const next =
              VIEW_MODES[
                (VIEW_MODES.indexOf(current.viewMode) + 1) % VIEW_MODES.length
              ];
            const applied = await changeDisplay({ viewMode: next });
            if (applied)
              toast(
                `View mode: ${VIEW_MODE_LABEL[applied.viewMode]}`,
                "success",
              );
          },
        },
        ...mcpCommands,
      ],
    }));
  },
});
