export const CHAT_MAX_CONVERSATIONS = 1000000;
export const CHAT_MAX_BYTES = 2 ** 40;

export type ChatLimitKey = "chat_max_conversations" | "chat_max_bytes";

export function clampChatLimit(key: ChatLimitKey, value: number): number {
  const max = key === "chat_max_conversations" ? CHAT_MAX_CONVERSATIONS : CHAT_MAX_BYTES;
  const finite = Number.isFinite(value) ? value : 1;
  return Math.min(max, Math.max(1, Math.floor(finite)));
}
