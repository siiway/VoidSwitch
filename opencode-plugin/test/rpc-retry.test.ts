/**
 * The palette's RPC call helper: it must retry only while the server part is
 * still booting (`rpc.unavailable`) and surface every other failure at once.
 * Exercised here rather than through the TUI part, which needs the Solid
 * runtime OpenCode provides.
 */
import { describe, expect, it } from "bun:test";
import {
  callRpc,
  describeRpcError,
  DIALOG_RETRY_DELAYS_MS,
  isRpcUnavailable,
  RPC_RETRY_DELAYS_MS,
} from "../src/rpc";

const unavailable = (): { type: string; message: string } => ({
  type: "rpc.unavailable",
  message: "RPC is unavailable: voidswitch",
});

/** Default backoff must stay short enough that the docs can promise "about 3.8 s". */
const DEFAULT_BACKOFF_MS = 3_750;

describe("isRpcUnavailable", () => {
  it("recognises the boot-time failure", () => {
    expect(isRpcUnavailable(unavailable())).toBe(true);
  });

  it("ignores everything else", () => {
    expect(isRpcUnavailable(new Error("boom"))).toBe(false);
    expect(isRpcUnavailable({ type: "rpc.internal" })).toBe(false);
    expect(isRpcUnavailable({ type: "rpc.method_not_found" })).toBe(false);
    expect(isRpcUnavailable({ type: "voidswitch.denied" })).toBe(false);
    expect(isRpcUnavailable(null)).toBe(false);
    expect(isRpcUnavailable("rpc.unavailable")).toBe(false);
  });
});

describe("callRpc", () => {
  it("returns the first successful result without waiting", async () => {
    const started = Date.now();
    let attempts = 0;
    const value = await callRpc(async () => {
      attempts += 1;
      return "ok";
    });
    expect(value).toBe("ok");
    expect(attempts).toBe(1);
    expect(Date.now() - started).toBeLessThan(100);
  });

  it("retries while the server part is booting", async () => {
    let attempts = 0;
    const value = await callRpc(async () => {
      attempts += 1;
      if (attempts < 3) throw unavailable();
      return attempts;
    }, [1, 1]);
    expect(value).toBe(3);
    expect(attempts).toBe(3);
  });

  it("rethrows a non-retryable failure immediately", async () => {
    let attempts = 0;
    const failure = { type: "voidswitch.nope", message: "denied" };
    await expect(
      callRpc(async () => {
        attempts += 1;
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(attempts).toBe(1);
  });

  it("gives up after the last delay and rethrows the boot failure", async () => {
    let attempts = 0;
    await expect(
      callRpc(async () => {
        attempts += 1;
        throw unavailable();
      }, [1, 1]),
    ).rejects.toMatchObject({ type: "rpc.unavailable" });
    // One immediate attempt plus one per delay.
    expect(attempts).toBe(3);
  });

  it("honours a caller-supplied delay list", async () => {
    const started = Date.now();
    let attempts = 0;
    await callRpc(async () => {
      attempts += 1;
      throw unavailable();
    }, [5]).catch(() => undefined);
    expect(attempts).toBe(2);
    expect(Date.now() - started).toBeLessThan(200);
  });

  it("keeps the default backoff bounded", () => {
    const total = RPC_RETRY_DELAYS_MS.reduce((sum, ms) => sum + ms, 0);
    expect(total).toBe(DEFAULT_BACKOFF_MS);
  });

  it("keeps the dialog backoff under a second", () => {
    const total = DIALOG_RETRY_DELAYS_MS.reduce((sum, ms) => sum + ms, 0);
    expect(total).toBe(750);
  });
});

describe("describeRpcError", () => {
  it("prefers the record's own message", () => {
    expect(describeRpcError(unavailable())).toBe(
      "RPC is unavailable: voidswitch",
    );
  });

  it("reads an Error", () => {
    expect(describeRpcError(new Error("gateway down"))).toBe("gateway down");
  });

  it("never renders [object Object] for a record", () => {
    expect(describeRpcError({ type: "rpc.unavailable" })).toBe(
      "rpc.unavailable",
    );
    expect(describeRpcError({ message: "nope" })).toBe("nope");
    expect(describeRpcError({ message: 123 })).toBe('{"message":123}');
    expect(describeRpcError({ code: 500 })).toBe('{"code":500}');
  });

  it("falls back to String when JSON cannot describe the value", () => {
    const withoutJson = { toJSON: () => undefined };
    expect(typeof describeRpcError(withoutJson)).toBe("string");
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(describeRpcError(cyclic)).toBe("[object Object]");
    // A null-prototype object has no toString either: never throw from a toast.
    const bare: Record<string, unknown> = Object.create(null);
    bare.self = bare;
    expect(typeof describeRpcError(bare)).toBe("string");
  });

  it("falls back to String for primitives", () => {
    expect(describeRpcError("boom")).toBe("boom");
    expect(describeRpcError(42)).toBe("42");
  });
});
