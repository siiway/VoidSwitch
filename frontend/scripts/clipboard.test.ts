import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import { writeClipboard } from "../src/lib/clipboard";

let clipboardWindow: GlobalWindow;
let originalGlobals: PropertyDescriptorMap;

beforeEach(() => {
  originalGlobals = Object.fromEntries(
    ["window", "document", "navigator", "HTMLElement"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
  );
  clipboardWindow = new GlobalWindow({ url: "http://10.114.1.2:27292" });
  Object.assign(globalThis, {
    window: clipboardWindow,
    document: clipboardWindow.document,
    navigator: clipboardWindow.navigator,
    HTMLElement: clipboardWindow.HTMLElement,
  });
});

afterEach(() => {
  for (const [key, descriptor] of Object.entries(originalGlobals)) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  clipboardWindow.happyDOM.abort();
});

function setSecureContext(isSecure: boolean) {
  Object.defineProperty(clipboardWindow, "isSecureContext", { value: isSecure, configurable: true });
}

function setCopyCommand(command: () => boolean) {
  Object.defineProperty(clipboardWindow.document, "execCommand", { value: command, configurable: true });
}

describe("writeClipboard", () => {
  test("prefers Clipboard API in secure contexts", async () => {
    setSecureContext(true);
    const writeText = mock(async () => {});
    Object.defineProperty(clipboardWindow.navigator, "clipboard", { value: { writeText }, configurable: true });
    const legacyCopy = mock(() => true);
    setCopyCommand(legacyCopy);

    await writeClipboard("safe text");

    expect(writeText).toHaveBeenCalledWith("safe text");
    expect(legacyCopy).not.toHaveBeenCalled();
  });

  test("copies synchronously via HTTP fallback inside the active dialog", async () => {
    setSecureContext(false);
    const dialog = clipboardWindow.document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const button = clipboardWindow.document.createElement("button");
    dialog.appendChild(button);
    clipboardWindow.document.body.appendChild(dialog);
    button.focus();
    let copiedValue = "";
    setCopyCommand(() => {
      const textarea = dialog.querySelector("textarea");
      expect(textarea).not.toBeNull();
      copiedValue = textarea?.value ?? "";
      expect(clipboardWindow.document.activeElement).toBe(textarea);
      return true;
    });

    const copying = writeClipboard("HTTP\n中文");
    expect(copiedValue).toBe("HTTP\n中文");
    await copying;
    expect(clipboardWindow.document.activeElement).toBe(button);
    expect(dialog.querySelector("textarea")).toBeNull();
  });

  test("reports denied Clipboard API writes without fake fallback success", async () => {
    setSecureContext(true);
    const error = new Error("permission denied");
    Object.defineProperty(clipboardWindow.navigator, "clipboard", {
      value: { writeText: async () => { throw error; } },
      configurable: true,
    });
    const legacyCopy = mock(() => true);
    setCopyCommand(legacyCopy);

    await expect(writeClipboard("secret")).rejects.toBe(error);
    expect(legacyCopy).not.toHaveBeenCalled();
  });

  test("rejects unsuccessful legacy copies and removes the temporary field", async () => {
    setSecureContext(false);
    setCopyCommand(() => false);

    await expect(writeClipboard("secret")).rejects.toThrow("Clipboard copy failed");
    expect(clipboardWindow.document.querySelector("textarea")).toBeNull();
  });

  test("cleans up when the legacy copy command throws", async () => {
    setSecureContext(false);
    setCopyCommand(() => { throw new Error("blocked"); });

    await expect(writeClipboard("secret")).rejects.toThrow("blocked");
    expect(clipboardWindow.document.querySelector("textarea")).toBeNull();
  });

  test("restores the user's text selection", async () => {
    setSecureContext(false);
    const paragraph = clipboardWindow.document.createElement("p");
    paragraph.textContent = "keep selected";
    clipboardWindow.document.body.appendChild(paragraph);
    const range = clipboardWindow.document.createRange();
    range.selectNodeContents(paragraph);
    clipboardWindow.document.getSelection()?.addRange(range);
    setCopyCommand(() => true);

    await writeClipboard("another value");

    expect(clipboardWindow.document.getSelection()?.toString()).toBe("keep selected");
  });
});
