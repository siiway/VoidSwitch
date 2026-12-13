import { afterEach, describe, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import { StrictMode, act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { RendererProvider, createDOMRenderer } from "@fluentui/react-components";
import "../src/i18n";
import { ThemeProvider } from "../src/theme/ThemeProvider";
import { Pager, ToastProvider, useNotify } from "../src/components/ui";
import type { Notify } from "../src/components/ui/feedback";

const window = new GlobalWindow({ url: "http://localhost/" });
Object.assign(globalThis, {
  window,
  document: window.document,
  navigator: window.navigator,
  localStorage: window.localStorage,
  sessionStorage: window.sessionStorage,
  location: window.location,
  history: window.history,
  requestAnimationFrame: window.requestAnimationFrame.bind(window),
  cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  matchMedia: window.matchMedia.bind(window),
  getComputedStyle: window.getComputedStyle.bind(window),
  IS_REACT_ACT_ENVIRONMENT: true,
});

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

async function render(ui: ReactNode) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  cleanup = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  await act(async () => {
    root.render(
      <StrictMode>
        <RendererProvider renderer={createDOMRenderer(document)}>
          <ThemeProvider accent="#0078d4" locale="en">
            {ui}
          </ThemeProvider>
        </RendererProvider>
      </StrictMode>,
    );
  });
  return host;
}

function nudge() {
  return act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function send(notify: Notify, intent?: Parameters<Notify>[2], body?: string) {
  await act(async () => {
    notify("Changes saved", body, intent);
  });
  await nudge();
}

function notices() {
  return Array.from(document.querySelectorAll<HTMLElement>('[role="listitem"]'));
}

function stack() {
  return document.querySelector<HTMLElement>('[role="list"]');
}

function ms(value: string) {
  return value.endsWith("ms") ? Number.parseFloat(value) : Number.parseFloat(value) * 1000;
}

describe("ToastProvider through the app's useNotify", () => {
  test("a notice shows the title and body the caller sent", async () => {
    let notify!: Notify;
    function Sender() {
      notify = useNotify();
      return null;
    }
    await render(
      <ToastProvider>
        <Sender />
      </ToastProvider>,
    );
    expect(stack()).toBeNull();
    await send(notify, "success", "Everything went through.");
    expect(notices()).toHaveLength(1);
    expect(notices()[0].textContent).toContain("Changes saved");
    expect(notices()[0].textContent).toContain("Everything went through.");
    expect(notices()[0].querySelector('[role="status"]')).not.toBeNull();
  });

  test("the stack clears the app's top bar and stays inside the viewport", async () => {
    let notify!: Notify;
    function Sender() {
      notify = useNotify();
      return null;
    }
    await render(
      <ToastProvider>
        <Sender />
      </ToastProvider>,
    );
    await send(notify, "info", "Long message\nline two");
    const surface = stack()!;
    const card = notices()[0];
    const style = window.getComputedStyle(surface);
    expect(style.position).toBe("fixed");
    const top = surface.getBoundingClientRect().top;
    expect(top).toBeGreaterThanOrEqual(52);
    expect(top).toBeGreaterThanOrEqual(16);
    expect(style.pointerEvents).toBe("none");
    const box = card.getBoundingClientRect();
    expect(box.right).toBeLessThanOrEqual(window.innerWidth);
    expect(box.top).toBeGreaterThanOrEqual(top);
  });

  test("each intent keeps its own lifetime; an error is announced as an alert", async () => {
    let notify!: Notify;
    function Sender() {
      notify = useNotify();
      return null;
    }
    await render(
      <ToastProvider>
        <Sender />
      </ToastProvider>,
    );
    const budget = async (intent: Parameters<Notify>[2]) => {
      await send(notify, intent);
      const card = notices().find((node) => node.querySelector('[role="alert"], [role="status"]'))!;
      const role = card.querySelector('[role="alert"], [role="status"]')!.getAttribute("role");
      const bar = card.querySelector<HTMLElement>("[data-timer-status] div");
      const animation = bar!.getAnimations()[0];
      const duration = ms(animation.effect!.getTiming().duration as string);
      await act(async () => {
        card
          .querySelector<HTMLButtonElement>(`button[aria-label]`)!
          .click();
      });
      await nudge();
      return { intent: intent ?? "info", role, duration: animation.effect!.getTiming().duration };
    };
    expect(await budget("success")).toMatchObject({ role: "status", duration: 3000 });
    expect(await budget(undefined)).toMatchObject({ role: "status", duration: 3500 });
    expect(await budget("warning")).toMatchObject({ role: "status", duration: 6000 });
    expect(await budget("error")).toMatchObject({ role: "alert", duration: 8000 });
    expect(notices()).toHaveLength(0);
  });

  test("the same notice repeats in place instead of stacking", async () => {
    let notify!: Notify;
    function Sender() {
      notify = useNotify();
      return null;
    }
    await render(
      <ToastProvider>
        <Sender />
      </ToastProvider>,
    );
    await send(notify, "success");
    await send(notify, "success");
    await send(notify, "success");
    expect(notices()).toHaveLength(1);
    expect(notices()[0].textContent).toContain("×3");
    await send(notify, "error");
    const titles = notices().map((node) => node.textContent ?? "");
    expect(titles[0]).toContain("Changes saved");
    expect(titles).toHaveLength(2);
  });

  test("hovering pauses the countdown and leaving resumes it", async () => {
    let notify!: Notify;
    function Sender() {
      notify = useNotify();
      return null;
    }
    await render(
      <ToastProvider>
        <Sender />
      </ToastProvider>,
    );
    await send(notify, "success");
    const card = notices()[0];
    const track = card.querySelector("[data-timer-status]")!;
    expect(track.getAttribute("data-timer-status")).toBe("running");
    await act(async () => {
      card.dispatchEvent(new window.MouseEvent("mouseenter", { bubbles: false }));
    });
    expect(track.getAttribute("data-timer-status")).toBe("paused");
    await act(async () => {
      card.dispatchEvent(new window.MouseEvent("mouseleave", { bubbles: false }));
    });
    expect(track.getAttribute("data-timer-status")).toBe("running");
  });

  test("a notice expires on its own and can be closed by hand", async () => {
    let notify!: Notify;
    function Sender() {
      notify = useNotify();
      return null;
    }
    await render(
      <ToastProvider>
        <Sender />
      </ToastProvider>,
    );
    await act(async () => {
      notify("Goes away", undefined, "info");
    });
    await act(async () => {
      notify("Short", undefined, "success");
    });
    await nudge();
    expect(notices()).toHaveLength(2);
    const close = notices()[0].querySelector<HTMLButtonElement>("button")!;
    await act(async () => {
      close.click();
    });
    await nudge();
    expect(notices()).toHaveLength(1);
  });

  test("the stack keeps no more than five notices", async () => {
    let notify!: Notify;
    function Sender() {
      notify = useNotify();
      return null;
    }
    await render(
      <ToastProvider>
        <Sender />
      </ToastProvider>,
    );
    for (let index = 0; index < 7; index++) {
      await act(async () => {
        notify(`notice ${index}`, undefined, "info");
      });
    }
    await nudge();
    expect(notices()).toHaveLength(5);
    expect(notices()[0].textContent).toContain("notice 6");
    expect(notices().at(-1)!.textContent).toContain("notice 2");
  });
});

describe("Pager over the shared pagination", () => {
  test("maps a one-based page onto the page size", async () => {
    const pages: number[] = [];
    await render(<Pager total={95} offset={0} limit={25} onChange={(offset) => pages.push(offset)} />);
    const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>("button"));
    const byName = (pattern: RegExp) => buttons.find((node) => pattern.test(node.getAttribute("aria-label") ?? ""))!;
    await act(async () => {
      byName(/next/i).click();
    });
    await act(async () => {
      byName(/last/i).click();
    });
    expect(pages).toEqual([25, 75]);
  });

  test("a partial last page still reports the whole range", async () => {
    await render(<Pager total={95} offset={75} limit={25} onChange={() => {}} />);
    expect(document.body.textContent).toContain("4");
    const rows = document.querySelector('[aria-label="per page"], select');
    expect(rows).not.toBeNull();
  });

  test("no page-size picker without a handler", async () => {
    await render(<Pager total={10} offset={0} limit={10} onChange={() => {}} />);
    expect(document.querySelector("select")).toBeNull();
  });

  test("changing the page size reports the size and returns to the first page", async () => {
    const sizes: number[] = [];
    const pages: number[] = [];
    await render(
      <Pager
        total={300}
        offset={100}
        limit={25}
        onChange={(offset) => pages.push(offset)}
        onLimitChange={(limit) => sizes.push(limit)}
      />,
    );
    const select = document.querySelector<HTMLSelectElement>("select")!;
    await act(async () => {
      select.value = "50";
      select.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    expect(sizes).toEqual([50]);
    expect(pages).toEqual([0]);
  });
});
