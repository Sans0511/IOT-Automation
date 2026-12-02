import { randomUUID } from "node:crypto";
import { isStepCount, streamText, type ModelMessage } from "ai";
import { NextResponse, type NextRequest } from "next/server";
import type { z } from "zod";
import {
  AiConfigurationError,
  createAiModel,
  getAiConfig,
} from "@/ai/client";
import { buildSystemPrompt } from "@/ai/prompts";
import { consumeDailyAiQuota, quotaResponseHeaders } from "@/ai/rateLimit";
import { createIoTTools } from "@/ai/tools";
import { aiChatRequestSchema, readMessageText } from "@/ai/types";
import {
  badRequestResponse,
  readJsonBody,
  serverErrorResponse,
  unauthorizedResponse,
} from "@/lib/api-helpers";
import { getAuthenticatedUser } from "@/lib/api-auth";
import { recordAuditLog, summarizeToolExecution } from "@/lib/audit-log";
import { logError } from "@/lib/logger";
import { errorMessage } from "@/ai/utils";

/** Allows a few tool round-trips before the final answer. */
const MAX_STEPS = 5;

function invalidRequestResponse(error: z.ZodError) {
  return NextResponse.json(
    {
      error: "Invalid request body",
      issues: error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    },
    { status: 400 },
  );
}

/**
 * POST /api/ai/chat
 *
 * Server-sent UI message stream compatible with the AI SDK. Requires the same
 * access-token cookie as the rest of the dashboard and enforces a per-user
 * daily quota before any provider call is made.
 */
export async function POST(request: NextRequest) {
  const user = getAuthenticatedUser(request);

  if (!user) {
    return unauthorizedResponse();
  }

  const body = await readJsonBody(request);

  if (!body) {
    return badRequestResponse("A valid JSON body is required");
  }

  const parsed = aiChatRequestSchema.safeParse(body);

  if (!parsed.success) {
    return invalidRequestResponse(parsed.error);
  }

  let config;

  try {
    config = getAiConfig();
  } catch (error) {
    if (error instanceof AiConfigurationError) {
      return NextResponse.json({ error: error.message }, { status: 503 });
    }

    return serverErrorResponse("AI chat", error);
  }

  const quota = await consumeDailyAiQuota(user.id);
  const headers = quotaResponseHeaders(quota);

  if (!quota.allowed) {
    return NextResponse.json(
      {
        error: "Daily AI request limit reached. Try again after the reset time.",
        limit: quota.limit,
        used: quota.used,
        resetAt: quota.resetAt,
      },
      {
        status: 429,
        headers: {
          ...headers,
          "Retry-After": String(quota.retryAfterSeconds),
        },
      },
    );
  }

  const messages: ModelMessage[] = parsed.data.messages.map((message) => ({
    role: message.role,
    content: readMessageText(message),
  }));

  const requestId = randomUUID();
  const sessionId = parsed.data.sessionId ?? null;
  const chatStartedAt = Date.now();
  let chatAuditSettled = false;

  try {
    const auditActor = {
      actorType: "USER" as const,
      userId: user.id,
      userEmail: user.email,
      userRole: user.role,
      sessionId,
      requestId,
    };
    const result = streamText({
      model: createAiModel(config),
      system: buildSystemPrompt({
        format: parsed.data.format,
        thinking: parsed.data.thinking,
      }),
      messages,
      tools: createIoTTools({ user, requestId, sessionId }),
      stopWhen: isStepCount(MAX_STEPS),
      temperature: config.temperature,
      maxOutputTokens: config.maxOutputTokens,
      onToolExecutionEnd: async (event) => {
        try {
          const toolOutput =
            event.toolOutput.type === "tool-result"
              ? event.toolOutput.output
              : undefined;
          const toolError =
            event.toolOutput.type === "tool-error"
              ? event.toolOutput.error
              : undefined;
          const summary = summarizeToolExecution(
            event.toolCall.toolName,
            event.toolCall.input,
            toolOutput,
            toolError,
          );

          await recordAuditLog({
            ...auditActor,
            source: "AI_TOOL",
            action: "tool.call",
            toolName: event.toolCall.toolName,
            farmId: summary.farmId,
            deviceId: summary.deviceId,
            outcome: summary.outcome,
            summary: summary.summary,
            input: event.toolCall.input,
            context: {
              toolCallId: event.toolCall.toolCallId,
              output: toolOutput,
              error: toolError,
            },
            errorCode: summary.errorCode,
            errorMessage: summary.errorMessage,
            durationMs: event.toolExecutionMs,
          });
        } catch (error) {
          logError("audit_tool_execution_failed", {
            userId: user.id,
            requestId,
            toolName: event.toolCall.toolName,
            error: errorMessage(error),
          });
        }
      },
      onError: async ({ error }) => {
        logError("ai_chat_stream_error", {
          userId: user.id,
          requestId,
          sessionId,
          error: errorMessage(error),
        });

        if (chatAuditSettled) {
          return;
        }

        chatAuditSettled = true;
        await recordAuditLog({
          ...auditActor,
          source: "AI_CHAT",
          action: "chat.request",
          outcome: "error",
          summary: "Copilot chat stream failed",
          input: {
            messageCount: messages.length,
            format: parsed.data.format ?? null,
            thinking: parsed.data.thinking ?? false,
          },
          context: { stage: "stream" },
          errorCode: "CHAT_STREAM_ERROR",
          errorMessage: errorMessage(error),
          durationMs: Date.now() - chatStartedAt,
        });
      },
      onAbort: async (event) => {
        if (chatAuditSettled) {
          return;
        }

        chatAuditSettled = true;
        await recordAuditLog({
          ...auditActor,
          source: "AI_CHAT",
          action: "chat.request",
          outcome: "failure",
          summary: "Copilot chat was aborted before completion",
          input: {
            messageCount: messages.length,
            format: parsed.data.format ?? null,
            thinking: parsed.data.thinking ?? false,
          },
          context: { stage: "aborted", reason: event.reason ?? null },
          errorCode: "ABORTED",
          durationMs: Date.now() - chatStartedAt,
        });
      },
      onEnd: async (event) => {
        if (chatAuditSettled) {
          return;
        }

        chatAuditSettled = true;
        await recordAuditLog({
          ...auditActor,
          source: "AI_CHAT",
          action: "chat.request",
          outcome: "success",
          summary: `Copilot chat completed with ${event.steps.length} step(s) and ${event.toolCalls.length} tool call(s)`,
          input: {
            messageCount: messages.length,
            format: parsed.data.format ?? null,
            thinking: parsed.data.thinking ?? false,
          },
          context: {
            model: config.model,
            stepCount: event.steps.length,
            toolCallCount: event.toolCalls.length,
            finishReason: event.finishReason,
            usage: event.usage,
          },
          durationMs: Date.now() - chatStartedAt,
        });
      },
    });

    return result.toUIMessageStreamResponse({ headers });
  } catch (error) {
    if (!chatAuditSettled) {
      chatAuditSettled = true;
      await recordAuditLog({
        actorType: "USER",
        userId: user.id,
        userEmail: user.email,
        userRole: user.role,
        sessionId,
        requestId,
        source: "AI_CHAT",
        action: "chat.request",
        outcome: "error",
        summary: "Copilot chat failed before streaming",
        input: {
          messageCount: messages.length,
          format: parsed.data.format ?? null,
          thinking: parsed.data.thinking ?? false,
        },
        errorCode: "CHAT_START_ERROR",
        errorMessage: errorMessage(error),
        durationMs: Date.now() - chatStartedAt,
      });
    }

    return serverErrorResponse("AI chat", error);
  }
}
