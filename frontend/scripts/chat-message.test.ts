import { describe, expect, test } from "bun:test";
import {
  chatMessageMenu,
  markdownToPlainText,
  type ChatMessageItem,
} from "../src/components/chat/ChatMessages";

const baseMessage: ChatMessageItem = {
  key: "m1",
  id: 10,
  role: "assistant",
  content: "hello",
};

describe("markdownToPlainText", () => {
  test("keeps inline code and fenced code blocks without fences or language tags", () => {
    expect(markdownToPlainText("run `bun test` now")).toBe("run bun test now");
    expect(markdownToPlainText("```ts\nconst x = 1;\nconsole.log(x);\n```")).toBe(
      "const x = 1;\nconsole.log(x);",
    );
    expect(markdownToPlainText("```\nplain\n\nblock\n```")).toBe("plain\n\nblock");
  });

  test("drops link urls and keeps link text, autolinks and images", () => {
    expect(markdownToPlainText("see [docs](https://example.com/docs) here")).toBe("see docs here");
    expect(markdownToPlainText("https://example.com")).toBe("https://example.com");
    expect(markdownToPlainText("![logo](https://example.com/logo.png)")).toBe("logo");
  });

  test("preserves headings, lists, task lists, quotes, tables and line breaks", () => {
    expect(markdownToPlainText("# Title\n\npara")).toBe("Title\n\npara");
    expect(markdownToPlainText("- a\n- b\n\n1. one\n2. two")).toBe("- a\n- b\n\n1. one\n2. two");
    expect(markdownToPlainText("- [x] done\n- [ ] todo")).toBe("- [x] done\n- [ ] todo");
    expect(markdownToPlainText("> quoted\n> text")).toBe("quoted\ntext");
    expect(markdownToPlainText("| a | b |\n| - | - |\n| 1 | 2 |")).toBe("a  b\n1  2");
    expect(markdownToPlainText("line1  \nline2")).toBe("line1\nline2");
    expect(markdownToPlainText("line1\nline2")).toBe("line1\nline2");
  });

  test("normalizes CRLF and handles empty input", () => {
    expect(markdownToPlainText("a\r\n\r\nb")).toBe("a\n\nb");
    expect(markdownToPlainText("a\rb")).toBe("a\nb");
    expect(markdownToPlainText("")).toBe("");
  });
});

describe("chatMessageMenu", () => {
  test("persisted assistant message offers all actions", () => {
    expect(chatMessageMenu(baseMessage, true)).toEqual({
      copyPlain: true,
      copyMarkdown: true,
      regenerate: true,
      fork: true,
      delete: true,
    });
  });

  test("persisted user message omits regenerate", () => {
    expect(chatMessageMenu({ ...baseMessage, role: "user" }, true)).toEqual({
      copyPlain: true,
      copyMarkdown: true,
      regenerate: false,
      fork: true,
      delete: true,
    });
  });

  test("non-persistent messages only offer copy", () => {
    expect(chatMessageMenu({ ...baseMessage, id: undefined }, true)).toEqual({
      copyPlain: true,
      copyMarkdown: true,
      regenerate: false,
      fork: false,
      delete: false,
    });
    expect(chatMessageMenu({ ...baseMessage, id: 0 }, true).fork).toBe(false);
    expect(chatMessageMenu({ ...baseMessage, id: -1 }, true).delete).toBe(false);
  });

  test("empty content hides copy actions", () => {
    expect(chatMessageMenu({ ...baseMessage, content: "" }, true)).toEqual({
      copyPlain: false,
      copyMarkdown: false,
      regenerate: true,
      fork: true,
      delete: true,
    });
  });

  test("tool and system messages never offer write actions", () => {
    for (const role of ["tool", "system"] as const) {
      expect(chatMessageMenu({ ...baseMessage, role }, true)).toEqual({
        copyPlain: true,
        copyMarkdown: true,
        regenerate: false,
        fork: false,
        delete: false,
      });
    }
  });

  test("running states block write actions even with an id", () => {
    for (const state of ["running", "waiting"]) {
      expect(chatMessageMenu({ ...baseMessage, state }, true)).toEqual({
        copyPlain: true,
        copyMarkdown: true,
        regenerate: false,
        fork: false,
        delete: false,
      });
    }
    expect(chatMessageMenu({ ...baseMessage, streaming: true }, true)).toEqual({
      copyPlain: true,
      copyMarkdown: true,
      regenerate: false,
      fork: false,
      delete: false,
    });
  });

  test("terminal error states allow write actions", () => {
    for (const state of ["failed", "error", "cancelled", "interrupted", "completed"]) {
      const menu = chatMessageMenu({ ...baseMessage, state }, true);
      expect(menu.fork).toBe(true);
      expect(menu.delete).toBe(true);
      expect(menu.regenerate).toBe(true);
    }
  });

  test("review mode without an action handler only offers copy", () => {
    expect(chatMessageMenu(baseMessage, false)).toEqual({
      copyPlain: true,
      copyMarkdown: true,
      regenerate: false,
      fork: false,
      delete: false,
    });
    expect(chatMessageMenu({ ...baseMessage, state: "completed" }, false)).toEqual({
      copyPlain: true,
      copyMarkdown: true,
      regenerate: false,
      fork: false,
      delete: false,
    });
  });
});
