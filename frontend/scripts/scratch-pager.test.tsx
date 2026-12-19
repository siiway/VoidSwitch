import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { FluentProvider, RendererProvider, createDOMRenderer, Portal } from "@fluentui/react-components";
import "../src/i18n";
import { ThemeProvider } from "../src/theme/ThemeProvider";

const window = new GlobalWindow({ url: "http://localhost/" });
const globals = {
  window, document: window.document, navigator: window.navigator,
  NodeFilter: window.NodeFilter, HTMLElement: window.HTMLElement, Element: window.Element,
  Event: window.Event, CustomEvent: window.CustomEvent,
  localStorage: window.localStorage, sessionStorage: window.sessionStorage,
  location: window.location, history: window.history,
  requestAnimationFrame: window.requestAnimationFrame.bind(window),
  cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  matchMedia: window.matchMedia.bind(window),
  getComputedStyle: window.getComputedStyle.bind(window),
  IS_REACT_ACT_ENVIRONMENT: true,
};

let descriptors: Map<string, PropertyDescriptor | undefined>;
beforeEach(() => {
  descriptors = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.assign(globalThis, globals);
});

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

describe("portal", () => {
  test("mounts content outside the application host and removes it on unmount", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    cleanup = async () => { await act(async () => root.unmount()); host.remove(); };
    await act(async () => {
      root.render(
        <RendererProvider renderer={createDOMRenderer(document)}>
          <ThemeProvider accent="#0078d4" locale="en">
            <FluentProvider targetDocument={document}>
              <Portal><div data-test="inside">hello</div></Portal>
            </FluentProvider>
          </ThemeProvider>
        </RendererProvider>,
      );
    });
    const content = document.querySelector('[data-test="inside"]');
    expect(content?.textContent).toBe("hello");
    expect(document.querySelectorAll('[data-test="inside"]')).toHaveLength(1);
    expect(host.contains(content)).toBe(false);
    await cleanup!();
    cleanup = undefined;
    expect(document.querySelector('[data-test="inside"]')).toBeNull();
  });
});
