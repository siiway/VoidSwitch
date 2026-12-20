import { describe, expect, test } from "bun:test";
import { matchesWildcard, type FilterField } from "@siiway/ui-react";
import { filterQuery, validFilter } from "../src/components/ui/filters";

describe("wildcard filters", () => {
  const fields: FilterField[] = [
    { id: "text", label: "Text", type: "text" },
    { id: "number", label: "Number", type: "number" },
  ];

  test("accepts text wildcard and retains saved list and empty conditions", () => {
    expect(validFilter(fields, { field: "text", operator: "wildcard", values: ["*GPT-?"] })).toBe(true);
    expect(validFilter(fields, { field: "number", operator: "wildcard", values: ["*"] })).toBe(false);
    expect(validFilter(fields, { field: "text", operator: "in", values: ["a", "b"] })).toBe(true);
    expect(validFilter(fields, { field: "number", operator: "notIn", values: ["1", "2"] })).toBe(true);
    expect(validFilter(fields, { field: "number", operator: "in", values: ["x"] })).toBe(false);
    expect(validFilter(fields, { field: "text", operator: "empty", values: [] })).toBe(true);
  });

  test("matches whole strings with literal punctuation and Unicode characters", () => {
    for (const [text, pattern, expected] of [
      ["GPT-4o", "gpt-?*", true],
      ["GPT-4o", "gpt", false],
      ["a%_\\.[x]", "a%_\\.[x]", true],
      ["aX_\\.[x]", "a%_\\.[x]", false],
      ["模型甲", "模型?", true],
      ["😀", "?", true],
      ["", "*", true],
      ["", "?", false],
    ] as const) expect(matchesWildcard(text, pattern)).toBe(expected);
  });

  test("query encoding keeps wildcard punctuation and ampersands intact", () => {
    const condition = { field: "model", operator: "wildcard" as const, values: ["*a&b?%_\\*"] };
    const encoded = filterQuery([condition]).get("filters")!;
    expect(encoded).not.toContain("&");
    expect(JSON.parse(encoded)).toEqual(condition);
  });
});
