import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { queryNumber, useQueryPatch, useQueryState, useUrlFilters } from "../src/lib/queryState";

const DEFAULTS = { model: "", status: "", client_ip: "", timeMode: "", start: "", end: "" };
let root: Root;
let testWindow: GlobalWindow;
let originalGlobals: PropertyDescriptorMap;

beforeEach(() => {
  originalGlobals = Object.fromEntries(
    ["window", "document", "navigator", "IS_REACT_ACT_ENVIRONMENT"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
  );
  testWindow = new GlobalWindow({ url: "http://localhost/" });
  Object.assign(globalThis, {
    window: testWindow,
    document: testWindow.document,
    navigator: testWindow.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  root = createRoot(document.createElement("div"));
});

afterEach(async () => {
  await act(async () => root.unmount());
  await testWindow.happyDOM.abort();
  for (const [key, descriptor] of Object.entries(originalGlobals)) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

async function renderQuery(search: string) {
  let state: {
    url: ReturnType<typeof useUrlFilters<typeof DEFAULTS>>;
    setCount: ReturnType<typeof useQueryState<number | null>>[1];
    setStatus: ReturnType<typeof useQueryState<string>>[1];
    patch: ReturnType<typeof useQueryPatch>;
  };
  function Harness() {
    const url = useUrlFilters(DEFAULTS, { status: "status_code", timeMode: "time" });
    const [, setCount] = useQueryState("count", null, queryNumber);
    const [, setStatus] = useQueryState("status_code", "");
    const patch = useQueryPatch();
    state = { url, setCount, setStatus, patch };
    return null;
  }
  const router = createMemoryRouter([{ path: "/", element: <Harness /> }], { initialEntries: [`/${search}`] });
  await act(async () => root.render(<RouterProvider router={router} />));
  return { router, getState: () => state! };
}

describe("query state updates", () => {
  test("clears every filter atomically while preserving non-filter state", async () => {
    const { router, getState } = await renderQuery("?model=gpt&status_code=4xx&client_ip=127&time=24h&start=old&end=new&detail=42&mode=debug&other=keep");
    const searches: string[] = [];
    const unsubscribe = router.subscribe((state) => searches.push(state.location.search));
    await act(async () => getState().url.clear());
    expect(router.state.location.search).toBe("?detail=42&mode=debug&other=keep");
    expect(searches).toEqual(["?detail=42&mode=debug&other=keep"]);
    expect(getState().url.any).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 550));
    expect(router.state.location.search).toBe("?detail=42&mode=debug&other=keep");
    unsubscribe();
  });

  test("commits a time preset and range with one navigation", async () => {
    const { router, getState } = await renderQuery("?model=gpt&time=custom&end=old&detail=42");
    const searches: string[] = [];
    const unsubscribe = router.subscribe((state) => searches.push(state.location.search));
    await act(async () => getState().url.setMany({ timeMode: "24h", start: "new", end: "" }));
    const params = new URLSearchParams(router.state.location.search);
    expect(Object.fromEntries(params)).toEqual({ model: "gpt", time: "24h", start: "new", detail: "42" });
    expect(searches).toHaveLength(1);
    unsubscribe();
  });

  test("composes synchronous writes across hook instances and updater functions", async () => {
    const { router, getState } = await renderQuery("?model=old&time=1h&start=old&count=1&detail=42");
    const { url, setCount, patch } = getState();
    await act(async () => {
      url.set("model", "new");
      setCount((count) => (count ?? 0) + 1);
      setCount((count) => (count ?? 0) + 1);
      patch({ mode: "debug" });
      url.setMany({ timeMode: "", start: "", end: "" });
    });
    expect(Object.fromEntries(new URLSearchParams(router.state.location.search))).toEqual({ model: "new", count: "3", detail: "42", mode: "debug" });
  });

  test("clear wins over a same-event status normalization", async () => {
    const { router, getState } = await renderQuery("?status_code=4&time=1h&start=old&detail=42");
    const { url } = getState();
    await act(async () => {
      url.set("status", "4xx");
      url.clear();
    });
    expect(router.state.location.search).toBe("?detail=42");
  });

  test("uses a fresh URL after navigation and back", async () => {
    const { router, getState } = await renderQuery("?model=initial&detail=1");
    await act(async () => getState().url.set("model", "edited"));
    await act(async () => router.navigate("/?model=linked&detail=2"));
    await act(async () => getState().url.set("client_ip", "127"));
    expect(Object.fromEntries(new URLSearchParams(router.state.location.search))).toEqual({ model: "linked", detail: "2", client_ip: "127" });
    await act(async () => router.navigate(-1));
    await act(async () => getState().url.clear());
    expect(router.state.location.search).toBe("?detail=1");
  });

  test("status normalization after clear reads the cleared value", async () => {
    const { router, getState } = await renderQuery("?status_code=4&time=1h&detail=42");
    const { url, setStatus } = getState();
    await act(async () => {
      url.clear();
      setStatus((current) => /^[1-5]$/.test(current) ? `${current}xx` : current);
    });
    expect(router.state.location.search).toBe("?detail=42");
  });
});
