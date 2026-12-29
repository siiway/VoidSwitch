import { afterEach, describe, expect, test } from "bun:test";
import { consumeChatStream, type ChatStreamEvent, type ChatStreamUsage } from "../src/lib/chatStream";
import { generateClientKey } from "../src/lib/chatClientKey";

const encoder = new TextEncoder();

function streamOf(chunks: (string | Uint8Array)[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk);
      }
      controller.close();
    },
  });
}

function sse(data: unknown, sep = "\n\n"): string {
  return `data: ${typeof data === "string" ? data : JSON.stringify(data)}${sep}`;
}

function delta(content: string): string {
  return sse({ choices: [{ delta: { content } }] });
}

function collect() {
  const deltas: string[] = [];
  const usages: ChatStreamUsage[] = [];
  const events: ChatStreamEvent[] = [];
  return {
    deltas,
    usages,
    events,
    handlers: {
      onDelta: (d: string) => deltas.push(d),
      onUsage: (u: ChatStreamUsage) => usages.push(u),
      onEvent: (e: ChatStreamEvent) => events.push(e),
    },
  };
}

const originalCrypto = Object.getOwnPropertyDescriptor(globalThis, "crypto");

afterEach(() => {
  if (originalCrypto) {
    Object.defineProperty(globalThis, "crypto", originalCrypto);
  } else {
    delete (globalThis as { crypto?: Crypto }).crypto;
  }
});

describe("consumeChatStream", () => {
  test("decodes multi-byte Chinese characters split across chunks", async () => {
    const payload = encoder.encode(delta("你好，世界🌏"));
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < payload.length; i += 3) chunks.push(payload.slice(i, i + 3));
    const out = collect();
    await consumeChatStream(streamOf(chunks), new AbortController().signal, out.handlers);
    expect(out.deltas).toEqual(["你好，世界🌏"]);
  });

  test("handles CRLF framing, [DONE], comments, empty and malformed frames", async () => {
    const out = collect();
    const body =
      ": keep-alive\r\n\r\n" +
      "data:\r\n\r\n" +
      "data: not-json\r\n\r\n" +
      "event: message\r\n" +
      sse({ choices: [{ delta: { content: "甲" } }] }, "\r\n\r\n") +
      sse({ choices: [{ delta: { content: "乙" } }] }, "\r\n\r\n") +
      "data: [DONE]\r\n\r\n" +
      sse({ choices: [{ delta: { content: "ignored" } }] });
    await consumeChatStream(streamOf([body]), new AbortController().signal, out.handlers);
    expect(out.deltas).toEqual(["甲", "乙"]);
    expect(out.events).toEqual([]);
    expect(out.usages).toEqual([]);
  });

  test("flushes complete frames while holding incomplete trailing data", async () => {
    const out = collect();
    const first = delta("一");
    await consumeChatStream(
      streamOf([first.slice(0, 12), first.slice(12) + delta("二")]),
      new AbortController().signal,
      out.handlers,
    );
    expect(out.deltas).toEqual(["一", "二"]);
  });

  test("reports usage with missing fields defaulted to zero", async () => {
    const out = collect();
    const body =
      sse({ usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }) +
      sse({ usage: { total_tokens: 7 } }) +
      sse({ choices: [{ delta: { content: "x" } }], usage: { prompt_tokens: 1 } });
    await consumeChatStream(streamOf([body]), new AbortController().signal, out.handlers);
    expect(out.usages).toEqual([
      { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      { prompt_tokens: 0, completion_tokens: 0, total_tokens: 7 },
      { prompt_tokens: 1, completion_tokens: 0, total_tokens: 0 },
    ]);
    expect(out.deltas).toEqual(["x"]);
  });

  test("emits state events only for typed fields", async () => {
    const out = collect();
    const body =
      sse({ run_id: 3, state: "running", approval_id: 9, error: "boom", tool: "search" }) +
      sse({ state: "done" }) +
      sse({ run_id: "1", state: 2, approval_id: "x", error: 4, tool: false }) +
      sse({ choices: [{ delta: { content: "" } }] });
    await consumeChatStream(streamOf([body]), new AbortController().signal, out.handlers);
    expect(out.events).toEqual([
      { run_id: 3, state: "running", approval_id: 9, error: "boom", tool: "search" },
      { state: "done" },
    ]);
    expect(out.deltas).toEqual([]);
  });

  test("works without optional handlers", async () => {
    const deltas: string[] = [];
    const body =
      sse({ choices: [{ delta: { content: "a" } }], usage: { total_tokens: 1 }, state: "s" });
    await consumeChatStream(streamOf([body]), new AbortController().signal, {
      onDelta: (d) => deltas.push(d),
    });
    expect(deltas).toEqual(["a"]);
  });

  test("stops immediately when signal is already aborted", async () => {
    const out = collect();
    const controller = new AbortController();
    controller.abort();
    let pulled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled = true;
        c.enqueue(encoder.encode(delta("no")));
        c.close();
      },
    });
    await consumeChatStream(body, controller.signal, out.handlers);
    expect(pulled).toBe(false);
    expect(out.deltas).toEqual([]);
  });

  test("cancels the reader when aborted mid-stream", async () => {
    const out = collect();
    const controller = new AbortController();
    let cancelCalls = 0;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(encoder.encode(delta("first")));
        c.enqueue(encoder.encode(delta("late")));
        c.close();
      },
      cancel() {
        cancelCalls += 1;
      },
    });
    await consumeChatStream(body, controller.signal, {
      ...out.handlers,
      onDelta: (d) => {
        out.handlers.onDelta(d);
        controller.abort();
      },
    });
    expect(out.deltas).toEqual(["first"]);
    expect(cancelCalls).toBe(1);
  });

  test("swallows reader.cancel rejection", async () => {
    const out = collect();
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(encoder.encode(delta("ok")));
        c.close();
      },
      cancel() {
        throw new Error("cancel failed");
      },
    });
    await consumeChatStream(body, new AbortController().signal, out.handlers);
    expect(out.deltas).toEqual(["ok"]);
  });
});

describe("generateClientKey", () => {
  test("produces a v4 UUID from getRandomValues", () => {
    const key = generateClientKey();
    expect(key).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  test("still produces a UUID over plain HTTP when crypto.randomUUID is missing", () => {
    Object.defineProperty(globalThis, "crypto", {
      configurable: true,
      writable: true,
      value: {
        getRandomValues<T extends ArrayBufferView | null>(array: T): T {
          const view = new Uint8Array((array as Uint8Array).buffer);
          for (let i = 0; i < view.length; i += 1) view[i] = 0xff;
          return array;
        },
      },
    });
    expect((globalThis.crypto as { randomUUID?: unknown }).randomUUID).toBeUndefined();
    const key = generateClientKey();
    expect(key).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
  });

  test("uses crypto.randomUUID when getRandomValues is absent", () => {
    Object.defineProperty(globalThis, "crypto", {
      configurable: true,
      writable: true,
      value: { randomUUID: () => "11111111-2222-4333-8444-555555555555" },
    });
    expect(generateClientKey()).toBe("11111111-2222-4333-8444-555555555555");
  });

  test("falls back to a prefixed key when crypto is unavailable", () => {
    Object.defineProperty(globalThis, "crypto", {
      configurable: true,
      writable: true,
      value: undefined,
    });
    const key = generateClientKey();
    expect(key).toMatch(/^chat-[0-9a-f]+-[0-9a-z.]+$/);
    expect(key.length).toBeLessThanOrEqual(255);
    expect(generateClientKey()).not.toBe(key);
  });

  test("falls back when crypto lacks both helpers", () => {
    Object.defineProperty(globalThis, "crypto", {
      configurable: true,
      writable: true,
      value: {},
    });
    expect(generateClientKey()).toMatch(/^chat-/);
  });
});
