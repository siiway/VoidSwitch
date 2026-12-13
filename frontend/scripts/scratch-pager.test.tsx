import { afterEach, describe, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { RendererProvider, createDOMRenderer } from "@fluentui/react-components";
import "../src/i18n";
import { ThemeProvider } from "../src/theme/ThemeProvider";
import { ToastProvider, useNotify } from "../src/components/ui";
import type { Notify } from "../src/components/ui/feedback";

const window = new GlobalWindow({ url: "http://localhost/" });
Object.assign(globalThis, {
  window, document: window.document, navigator: window.navigator,
  localStorage: window.localStorage, sessionStorage: window.sessionStorage,
  location: window.location, history: window.history,
  requestAnimationFrame: window.requestAnimationFrame.bind(window),
  cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  matchMedia: window.matchMedia.bind(window),
  getComputedStyle: window.getComputedStyle.bind(window),
  IS_REACT_ACT_ENVIRONMENT: true,
});

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => { await cleanup?.(); cleanup = undefined; });

describe("toast", () => {
  test("dumps", async () => {
    let notify!: Notify;
    function Sender() { notify = useNotify(); return null; }
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    cleanup = async () => { await act(async () => root.unmount()); host.remove(); };
    await act(async () => {
      root.render(
        <RendererProvider renderer={createDOMRenderer(document)}>
          <ThemeProvider accent="#0078d4" locale="en">
            <ToastProvider><Sender /></ToastProvider>
          </ThemeProvider>
        </RendererProvider>,
      );
    });
    await act(async () => { notify("Changes saved", "body", "success"); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    console.log("HOST", host.innerHTML.length, "BODY", document.body.innerHTML.length);
    console.log("LIST", document.querySelectorAll('[role="list"]').length, "ITEMS", document.querySelectorAll('[role="listitem"]').length);
    console.log(document.body.innerHTML.slice(-2500));
    throw new Error("dump");
  });
});
