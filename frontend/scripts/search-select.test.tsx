import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { FluentProvider, RendererProvider, createDOMRenderer } from "@fluentui/react-components";
import { SearchSelect, type SearchSelectProps } from "@siiway/ui-react";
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

async function render(props: Partial<SearchSelectProps> = {}) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  cleanup = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  await act(async () => {
    root.render(
      <RendererProvider renderer={createDOMRenderer(document)}>
        <ThemeProvider accent="#0078d4" locale="en">
          <FluentProvider targetDocument={document}>
            <SearchSelect label="Models" empty="Empty" noMatch="No match" value={[]} onChange={() => {}}
              autoOpen options={[
                { value: "a", label: "Alpha", group: "Chat" },
                { value: "b", label: "Beta", group: "Ungrouped" },
                { value: "c", label: "Gamma", group: "Chat" },
              ]} {...props} />
          </FluentProvider>
        </ThemeProvider>
      </RendererProvider>,
    );
  });
  return host;
}

describe("SearchSelect", () => {
  test("groups existing metadata without dropping options and fills its container", async () => {
    const host = await render();
    const groups = Array.from(document.querySelectorAll('[role="group"]'));
    expect(groups).toHaveLength(2);
    expect(groups[0].textContent).toContain("Alpha");
    expect(groups[0].textContent).toContain("Gamma");
    expect(groups[1].textContent).toContain("Beta");
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(3);
    expect(host.querySelector('[role="combobox"]')?.parentElement?.style.width).toBe("100%");
  });

  test("removing a selected model preserves the other identifiers", async () => {
    let selected: string[] = [];
    const host = await render({ multiple: true, value: ["b", "a"], onChange: (next) => { selected = next; } });
    const alpha = Array.from(host.querySelectorAll("button")).find((button) => button.getAttribute("aria-label")?.endsWith(": Alpha"));
    expect(alpha).toBeDefined();
    await act(async () => { (alpha as HTMLElement).click(); });
    expect(selected).toEqual(["b"]);
  });

  test("supports ungrouped sources without inventing categories", async () => {
    await render({ options: [{ value: "upstream", label: "Provider / upstream" }] });
    expect(document.querySelectorAll('[role="group"]')).toHaveLength(0);
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(1);
  });
});
