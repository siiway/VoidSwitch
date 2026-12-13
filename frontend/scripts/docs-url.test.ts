import { describe, expect, test } from "bun:test";
import { DOCS_URL, docsUrl } from "../src/components/nav";

describe("docsUrl", () => {
  test("falls back to the public site", () => {
    expect(docsUrl("zh")).toBe(DOCS_URL);
    expect(docsUrl("zh", undefined)).toBe(DOCS_URL);
    expect(docsUrl("zh", "")).toBe(DOCS_URL);
  });

  test("appends the English locale", () => {
    expect(docsUrl("en")).toBe(`${DOCS_URL}en/`);
    expect(docsUrl("en-US", "https://docs.example.org/vs/")).toBe(
      "https://docs.example.org/vs/en/",
    );
  });

  test("takes a configured root with or without a trailing slash", () => {
    expect(docsUrl("zh", "https://docs.example.org")).toBe("https://docs.example.org/");
    expect(docsUrl("zh", "https://docs.example.org/vs")).toBe("https://docs.example.org/vs/");
  });

  test("ignores values a link must not carry", () => {
    for (const value of [
      "javascript:alert(1)",
      "ftp://docs.example.org/",
      "https://user:secret@docs.example.org/",
      "https://docs.example.org/?a=1",
      "https://docs.example.org/#frag",
      "not a url",
    ]) {
      expect(docsUrl("zh", value)).toBe(DOCS_URL);
    }
  });
});
