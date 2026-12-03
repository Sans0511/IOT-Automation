"use client";

import { useEffect, useRef, useState } from "react";
import { describeAssistantFailure } from "@/lib/client-errors";
import {
  AI_HEADER_TIMEOUT_MS,
  fetchWithTimeout,
  RequestTimeoutError,
} from "@/lib/client-request";
import { fetchWithSessionRetry } from "@/lib/client-session";
import {
  buildApiHistory,
  confirmationToPrompt,
} from "./confirmations";
import { readUIMessageStream } from "./stream";
import type {
  AssistantErrorInfo,
  AssistantFormat,
  AssistantMessage,
  AssistantQuota,
  ConfirmationState,
  PendingConfirmation,
} from "./types";
import { createId, isRecord, upsertToolActivity } from "./utils";

class AssistantRequestError extends Error {
  readonly info: AssistantErrorInfo;

  constructor(info: AssistantErrorInfo) {
    super(info.message);
    this.name = "AssistantRequestError";
    this.info = info;
  }
}

function readHeaderInt(value: string | null): number | null {
  if (value === null) {
    return null;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function updateQuotaFromHeaders(
  headers: Headers,
  previous: AssistantQuota | null,
): AssistantQuota | null {
  const limit = readHeaderInt(headers.get("X-AI-RateLimit-Limit"));
  const remaining = readHeaderInt(headers.get("X-AI-RateLimit-Remaining"));
  const resetAt = headers.get("X-AI-RateLimit-Reset");
  const degradedHeader = headers.get("X-AI-RateLimit-Degraded");

  if (
    limit === null &&
    remaining === null &&
    !resetAt &&
    degradedHeader === null
  ) {
    return previous;
  }

  return {
    limit: limit ?? previous?.limit ?? 0,
    remaining: remaining ?? previous?.remaining ?? 0,
    resetAt: resetAt ?? previous?.resetAt ?? null,
    degraded: degradedHeader === "true",
  };
}

async function readErrorPayload(
  response: Response,
): Promise<Record<string, unknown> | null> {
  try {
    const payload: unknown = await response.json();
    return isRecord(payload) ? payload : null;
  } catch {
    return null;
  }
}

function describeHttpError(
  response: Response,
  payload: Record<string, unknown> | null,
): AssistantErrorInfo {
  const serverMessage =
    payload && typeof payload.error === "string" ? payload.error : null;
  const resetAt =
    response.headers.get("X-AI-RateLimit-Reset") ??
    (payload && typeof payload.resetAt === "string" ? payload.resetAt : null);

  return describeAssistantFailure(response.status, serverMessage, resetAt);
}

export function useIoTAssistant() {
  const [messages, setMessages] = useState<AssistantMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState<AssistantErrorInfo | null>(null);
  const [quota, setQuota] = useState<AssistantQuota | null>(null);
  const [format, setFormat] = useState<AssistantFormat>("text");
  const [thinking, setThinking] = useState(false);
  const [confirmationStates, setConfirmationStates] = useState<
    Record<string, ConfirmationState>
  >({});

  const abortRef = useRef<AbortController | null>(null);
  const streamingRef = useRef(false);
  const sessionIdRef = useRef(createId("session"));

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  async function sendMessage(
    rawText: string,
    displayText?: string,
  ): Promise<void> {
    const text = rawText.trim();

    if (!text || streamingRef.current) {
      return;
    }

    setError(null);

    const userMessage: AssistantMessage = {
      id: createId("user"),
      role: "user",
      text,
      displayText: displayText?.trim() || undefined,
      reasoning: "",
      tools: [],
    };
    const assistantId = createId("assistant");
    const assistantMessage: AssistantMessage = {
      id: assistantId,
      role: "assistant",
      text: "",
      reasoning: "",
      tools: [],
    };
    const history = buildApiHistory(
      [...messages, userMessage],
      confirmationStates,
    );

    setMessages((current) => [...current, userMessage, assistantMessage]);
    streamingRef.current = true;
    setIsStreaming(true);

    const controller = new AbortController();
    abortRef.current = controller;

    const update = (
      updater: (message: AssistantMessage) => AssistantMessage,
    ) => {
      setMessages((current) =>
        current.map((message) =>
          message.id === assistantId ? updater(message) : message,
        ),
      );
    };

    const dropEmptyAssistant = () => {
      setMessages((current) =>
        current.filter(
          (message) =>
            !(
              message.id === assistantId &&
              !message.text &&
              !message.reasoning &&
              message.tools.length === 0
            ),
        ),
      );
    };

    // The provider can be slow to send headers. Bound that wait explicitly
    // instead of leaving the user on a request that may never settle.
    let headerTimedOut = false;
    const headerTimeout = setTimeout(() => {
      headerTimedOut = true;
      controller.abort(new RequestTimeoutError(AI_HEADER_TIMEOUT_MS));
    }, AI_HEADER_TIMEOUT_MS);

    try {
      const response = await fetchWithSessionRetry("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: history,
          format,
          thinking,
          sessionId: sessionIdRef.current,
        }),
        signal: controller.signal,
      });

      clearTimeout(headerTimeout);
      setQuota((previous) => updateQuotaFromHeaders(response.headers, previous));

      if (!response.ok) {
        const payload = await readErrorPayload(response);
        throw new AssistantRequestError(describeHttpError(response, payload));
      }

      await readUIMessageStream(response, {
        onTextDelta: (delta) => {
          update((message) => ({ ...message, text: message.text + delta }));
        },
        onReasoningDelta: (delta) => {
          update((message) => ({
            ...message,
            reasoning: message.reasoning + delta,
          }));
        },
        onToolStart: ({ toolCallId, toolName }) => {
          update((message) => ({
            ...message,
            tools: upsertToolActivity(message.tools, {
              toolCallId,
              toolName,
              state: "input-streaming",
            }),
          }));
        },
        onToolInput: ({ toolCallId, toolName, input }) => {
          update((message) => ({
            ...message,
            tools: upsertToolActivity(message.tools, {
              toolCallId,
              toolName,
              input,
              state: "input-available",
            }),
          }));
        },
        onToolOutput: ({ toolCallId, output }) => {
          update((message) => ({
            ...message,
            tools: upsertToolActivity(message.tools, {
              toolCallId,
              output,
              state: "output-available",
            }),
          }));
        },
        onToolError: ({ toolCallId, toolName, errorText }) => {
          update((message) => ({
            ...message,
            tools: upsertToolActivity(message.tools, {
              toolCallId,
              toolName,
              errorText,
              state: "output-error",
            }),
          }));
        },
        onStreamError: (errorText) => {
          update((message) => ({ ...message, error: errorText }));
        },
      });

      update((message) =>
        !message.text &&
        !message.reasoning &&
        !message.error &&
        message.tools.length === 0
          ? {
              ...message,
              error:
                "The assistant returned no content. Please try again or rephrase your question.",
            }
          : message,
      );
    } catch (caught) {
      clearTimeout(headerTimeout);

      if (headerTimedOut) {
        setError({
          message: "The assistant is taking too long to respond.",
          hint: "Check your connection and try again. / சிறிது நேரம் கழித்து மீண்டும் முயற்சிக்கவும்.",
          retryable: true,
        });
        dropEmptyAssistant();
      } else if (controller.signal.aborted) {
        update((message) => ({ ...message, stopped: true }));
      } else {
        const info =
          caught instanceof AssistantRequestError
            ? caught.info
            : {
                message: "Unable to reach the assistant.",
                hint:
                  caught instanceof Error ? caught.message : "Network error.",
                retryable: true,
              };

        setError(info);
        dropEmptyAssistant();
      }
    } finally {
      clearTimeout(headerTimeout);
      streamingRef.current = false;
      setIsStreaming(false);

      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    }
  }

  function stopStreaming(): void {
    abortRef.current?.abort();
  }

  function clearConversation(): void {
    abortRef.current?.abort();
    sessionIdRef.current = createId("session");
    setMessages([]);
    setError(null);
    setConfirmationStates({});
  }

  function confirmAction(confirmation: PendingConfirmation): void {
    if (streamingRef.current) {
      return;
    }

    setConfirmationStates((current) => ({
      ...current,
      [confirmation.id]: "confirmed",
    }));

    // The API needs the exact token, device, and state. The user only sees a
    // short confirmation because the confirmation card supplies those values.
    const label = confirmation.requestedLabel;
    const displayText = `Confirmed: ${label.charAt(0).toUpperCase()}${label.slice(
      1,
    )} ${confirmation.deviceName} on ${confirmation.farmName}.`;

    void sendMessage(confirmationToPrompt(confirmation), displayText);
  }

  function cancelAction(confirmation: PendingConfirmation): void {
    setConfirmationStates((current) => ({
      ...current,
      [confirmation.id]: "cancelled",
    }));

    // Consume the single-use token and record the rejection server-side.
    void fetchWithTimeout(
      `/api/ai/confirmations/${encodeURIComponent(confirmation.id)}/cancel`,
      {
        method: "POST",
        credentials: "same-origin",
      },
      10_000,
    ).catch(() => {
      // The token expires on its own if the audit/cancel request fails.
    });
  }

  return {
    messages,
    isStreaming,
    error,
    quota,
    format,
    setFormat,
    thinking,
    setThinking,
    confirmationStates,
    sendMessage,
    stopStreaming,
    clearConversation,
    confirmAction,
    cancelAction,
    dismissError: () => setError(null),
  };
}
