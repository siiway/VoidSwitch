export interface ChatStreamUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface ChatStreamEvent {
  run_id?: number;
  state?: string;
  approval_id?: number;
  error?: string;
  tool?: string;
}

export interface ChatStreamHandlers {
  onDelta: (delta: string) => void;
  onUsage?: (usage: ChatStreamUsage) => void;
  onEvent?: (event: ChatStreamEvent) => void;
}

export async function consumeChatStream(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  handlers: ChatStreamHandlers,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });

  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done || signal.aborted) break;
      buffer += decoder.decode(value, { stream: true });

      let match: RegExpExecArray | null;
      while ((match = /\r?\n\r?\n/.exec(buffer)) !== null) {
        const block = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        for (const raw of block.split(/\r?\n/)) {
          const line = raw.trim();
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (signal.aborted || data === "[DONE]") return;
          if (!data) continue;
          try {
            const obj = JSON.parse(data) as {
              choices?: { delta?: { content?: string } }[];
              usage?: Partial<ChatStreamUsage>;
              run_id?: number;
              state?: string;
              approval_id?: number;
              error?: string;
              tool?: string;
            };
            const delta = obj?.choices?.[0]?.delta?.content;
            if (typeof delta === "string" && delta) handlers.onDelta(delta);
            if (signal.aborted) return;
            if (obj?.usage) {
              handlers.onUsage?.({
                prompt_tokens: obj.usage.prompt_tokens ?? 0,
                completion_tokens: obj.usage.completion_tokens ?? 0,
                total_tokens: obj.usage.total_tokens ?? 0,
              });
            }
            if (signal.aborted) return;
            const event: ChatStreamEvent = {};
            if (typeof obj?.run_id === "number") event.run_id = obj.run_id;
            if (typeof obj?.state === "string") event.state = obj.state;
            if (typeof obj?.approval_id === "number") event.approval_id = obj.approval_id;
            if (typeof obj?.error === "string") event.error = obj.error;
            if (typeof obj?.tool === "string") event.tool = obj.tool;
            if (Object.keys(event).length > 0) handlers.onEvent?.(event);
          } catch {
            /* ignore keep-alives and malformed frames */
          }
        }
      }
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}
