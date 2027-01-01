import { expect, test } from "bun:test";
import { chatLinkFor } from "../src/components/RequestDetailDialog";
import type { RequestLog } from "../src/api/types";

const base = {
  id: 42, ts: "2026-12-29T00:00:00Z", success: true, total_tokens: 1, prompt_tokens: 1, completion_tokens: 0,
  stream: false, attempts: 1, provider_attempts: 1, network_attempts: 1,
  conversation_id: 7, message_id: 8, chat_user_id: 3, chat_available: true,
} as RequestLog;

test("chat log link carries conversation, message and request_log_id", () => {
  expect(chatLinkFor(base, true, 3)).toBe("/chat?conversation=7&message=8&request_log_id=42");
});

test("cross-user review adds user_id only for another owner-visible user", () => {
  expect(chatLinkFor(base, true, 1)).toBe("/chat?conversation=7&message=8&user_id=3&request_log_id=42");
  expect(chatLinkFor(base, false, 3)).toBe("/chat?conversation=7&message=8&request_log_id=42");
  expect(chatLinkFor(base, false, 1)).toBeNull();
  expect(chatLinkFor({ ...base, chat_available: false }, true, 1)).toBeNull();
});
