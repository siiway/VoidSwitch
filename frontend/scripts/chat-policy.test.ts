import { describe, expect, test } from "bun:test";
import {
  CHAT_MAX_BYTES,
  CHAT_MAX_CONVERSATIONS,
  clampChatLimit,
} from "../src/lib/chatPolicy";

describe("chat policy helpers", () => {
  test("byte limit is 2 ** 40 and clamps to the backend range", () => {
    expect(CHAT_MAX_BYTES).toBe(2 ** 40);
    expect(CHAT_MAX_BYTES).toBe(1099511627776);
    expect(CHAT_MAX_CONVERSATIONS).toBe(1000000);
    expect(clampChatLimit("chat_max_bytes", CHAT_MAX_BYTES + 1)).toBe(CHAT_MAX_BYTES);
    expect(clampChatLimit("chat_max_bytes", 0)).toBe(1);
    expect(clampChatLimit("chat_max_conversations", 1.9)).toBe(1);
  });
});
