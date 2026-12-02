import { isRecord } from "./utils";

/**
 * Handlers for the subset of the AI SDK UI message stream this UI renders.
 *
 * The server route returns `result.toUIMessageStreamResponse()`, which is an
 * SSE stream of JSON `UIMessageChunk` values terminated by `data: [DONE]`.
 */
export interface UIMessageStreamHandlers {
  onTextDelta?: (delta: string) => void;
  onReasoningDelta?: (delta: string) => void;
  onToolStart?: (event: { toolCallId: string; toolName: string }) => void;
  onToolInput?: (event: {
    toolCallId: string;
    toolName?: string;
    input: unknown;
  }) => void;
  onToolOutput?: (event: { toolCallId: string; output: unknown }) => void;
  onToolError?: (event: {
    toolCallId: string;
    toolName?: string;
    errorText: string;
  }) => void;
  onStreamError?: (errorText: string) => void;
}

function readString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function dispatchChunk(
  chunk: unknown,
  handlers: UIMessageStreamHandlers,
): void {
  if (!isRecord(chunk)) {
    return;
  }

  switch (chunk.type) {
    case "text-delta": {
      const delta = readString(chunk.delta);

      if (delta) {
        handlers.onTextDelta?.(delta);
      }
      return;
    }
    case "reasoning-delta": {
      const delta = readString(chunk.delta);

      if (delta) {
        handlers.onReasoningDelta?.(delta);
      }
      return;
    }
    case "tool-input-start": {
      const toolCallId = readString(chunk.toolCallId);
      const toolName = readString(chunk.toolName);

      if (toolCallId && toolName) {
        handlers.onToolStart?.({ toolCallId, toolName });
      }
      return;
    }
    case "tool-input-available": {
      const toolCallId = readString(chunk.toolCallId);

      if (toolCallId) {
        handlers.onToolInput?.({
          toolCallId,
          toolName: readString(chunk.toolName) ?? undefined,
          input: chunk.input,
        });
      }
      return;
    }
    case "tool-input-error": {
      const toolCallId = readString(chunk.toolCallId);

      if (toolCallId) {
        handlers.onToolError?.({
          toolCallId,
          toolName: readString(chunk.toolName) ?? undefined,
          errorText:
            readString(chunk.errorText) ?? "The assistant sent invalid tool input.",
        });
      }
      return;
    }
    case "tool-output-available": {
      const toolCallId = readString(chunk.toolCallId);

      if (toolCallId) {
        handlers.onToolOutput?.({ toolCallId, output: chunk.output });
      }
      return;
    }
    case "tool-output-error": {
      const toolCallId = readString(chunk.toolCallId);

      if (toolCallId) {
        handlers.onToolError?.({
          toolCallId,
          errorText:
            readString(chunk.errorText) ?? "The tool call failed unexpectedly.",
        });
      }
      return;
    }
    case "tool-output-denied": {
      const toolCallId = readString(chunk.toolCallId);

      if (toolCallId) {
        handlers.onToolError?.({
          toolCallId,
          errorText: "The tool call was denied.",
        });
      }
      return;
    }
    case "error": {
      handlers.onStreamError?.(
        readString(chunk.errorText) ?? "The assistant stopped unexpectedly.",
      );
      return;
    }
    default:
      return;
  }
}

function processEvent(raw: string, handlers: UIMessageStreamHandlers): void {
  const dataLines: string[] = [];

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trimStart();

    if (trimmed.startsWith("data:")) {
      dataLines.push(trimmed.slice(5).trimStart());
    }
  }

  const payload = dataLines.join("\n").trim();

  if (!payload || payload === "[DONE]") {
    return;
  }

  let chunk: unknown;

  try {
    chunk = JSON.parse(payload);
  } catch {
    // Ignore malformed keep-alive or partial frames.
    return;
  }

  dispatchChunk(chunk, handlers);
}

function drainEvents(
  buffer: string,
  handlers: UIMessageStreamHandlers,
): string {
  let remaining = buffer;

  while (true) {
    const match = /\r?\n\r?\n/.exec(remaining);

    if (!match || match.index === undefined) {
      return remaining;
    }

    const raw = remaining.slice(0, match.index);
    remaining = remaining.slice(match.index + match[0].length);
    processEvent(raw, handlers);
  }
}

/** Reads an SSE UI message stream to completion. */
export async function readUIMessageStream(
  response: Response,
  handlers: UIMessageStreamHandlers,
): Promise<void> {
  const reader = response.body?.getReader();

  if (!reader) {
    throw new Error("The assistant returned an empty response body.");
  }

  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();

      if (done) {
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      buffer = drainEvents(buffer, handlers);
    }

    buffer += decoder.decode();

    if (buffer.trim()) {
      processEvent(buffer, handlers);
    }
  } finally {
    reader.releaseLock();
  }
}
