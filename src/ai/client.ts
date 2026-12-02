import { createOpenAI } from "@ai-sdk/openai";
import type { LanguageModel } from "ai";

const DEFAULT_MODEL = "gpt-4o-mini";
const DEFAULT_MAX_OUTPUT_TOKENS = 1_024;
const DEFAULT_TEMPERATURE = 0.2;
const MAX_OUTPUT_TOKENS_CEILING = 8_192;

/** Raised when the AI provider is not configured; safe to show to clients. */
export class AiConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiConfigurationError";
  }
}

export interface AiConfig {
  apiKey: string;
  baseUrl?: string;
  model: string;
  temperature: number;
  maxOutputTokens: number;
}

function readNumber(
  name: string,
  fallback: number,
  { min, max }: { min: number; max: number },
): number {
  const raw = process.env[name]?.trim();

  if (!raw) {
    return fallback;
  }

  const value = Number(raw);

  if (!Number.isFinite(value)) {
    return fallback;
  }

  return Math.min(max, Math.max(min, value));
}

function readInteger(
  name: string,
  fallback: number,
  { min, max }: { min: number; max: number },
): number {
  return Math.round(readNumber(name, fallback, { min, max }));
}

/**
 * Reads AI configuration once per call.
 *
 * `AI_BASE_URL` makes the provider OpenAI-compatible, so OpenRouter, Groq,
 * Azure OpenAI gateways, or a local server can be used without code changes.
 */
export function getAiConfig(): AiConfig {
  const apiKey = process.env.AI_API_KEY?.trim();

  if (!apiKey) {
    throw new AiConfigurationError(
      "AI assistant is not configured. Set AI_API_KEY on the server.",
    );
  }

  return {
    apiKey,
    baseUrl: process.env.AI_BASE_URL?.trim() || undefined,
    model: process.env.AI_MODEL?.trim() || DEFAULT_MODEL,
    temperature: readNumber("AI_TEMPERATURE", DEFAULT_TEMPERATURE, {
      min: 0,
      max: 2,
    }),
    maxOutputTokens: readInteger(
      "AI_MAX_OUTPUT_TOKENS",
      DEFAULT_MAX_OUTPUT_TOKENS,
      { min: 64, max: MAX_OUTPUT_TOKENS_CEILING },
    ),
  };
}

/** Creates the chat model used by the AI routes and tools. */
export function createAiModel(config = getAiConfig()): LanguageModel {
  const provider = createOpenAI({
    apiKey: config.apiKey,
    baseURL: config.baseUrl,
  });

  // `.chat()` is used instead of the default responses API so that
  // OpenAI-compatible providers keep working.
  return provider.chat(config.model);
}
