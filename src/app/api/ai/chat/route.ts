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

  try {
    const requestId = randomUUID();
    const result = streamText({
      model: createAiModel(config),
      system: buildSystemPrompt({
        format: parsed.data.format,
        thinking: parsed.data.thinking,
      }),
      messages,
      tools: createIoTTools({ user, requestId }),
      stopWhen: isStepCount(MAX_STEPS),
      temperature: config.temperature,
      maxOutputTokens: config.maxOutputTokens,
      onError: ({ error }) => {
        logError("ai_chat_stream_error", {
          userId: user.id,
          requestId,
          sessionId: parsed.data.sessionId ?? null,
          error: errorMessage(error),
        });
      },
    });

    return result.toUIMessageStreamResponse({ headers });
  } catch (error) {
    return serverErrorResponse("AI chat", error);
  }
}
