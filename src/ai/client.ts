import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";

const DEFAULT_MODEL = "gemini-3.5-flash-lite";
const DEFAULT_MAX_OUTPUT_TOKENS = 1_024;
const DEFAULT_TEMPERATURE = 0.2;
const MAX_OUTPUT_TOKENS_CEILING = 8_192;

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
  { min, max }: { min: number; max: number }
): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function readInteger(
  name: string,
  fallback: number,
  { min, max }: { min: number; max: number }
): number {
  return Math.round(readNumber(name, fallback, { min, max }));
}

export function getAiConfig(): AiConfig {
  const apiKey = process.env.AI_API_KEY?.trim();

  if (!apiKey) {
    throw new AiConfigurationError(
      "AI assistant is not configured. Set AI_API_KEY on the server."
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
      { min: 64, max: MAX_OUTPUT_TOKENS_CEILING }
    ),
  };
}

export function createAiModel(config = getAiConfig()): LanguageModel {
  const provider = createOpenAICompatible({
    name: "openai-compatible",
    apiKey: config.apiKey,
    baseURL: config.baseUrl ?? "https://api.openai.com/v1",
  });

  return provider.chatModel(config.model);
}
