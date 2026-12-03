import { z } from "zod";

/**
 * Response shapes the assistant can be asked to produce.
 *
 * The instruction text lives in `formats.ts`; this enum is the API contract.
 */
export const AI_RESPONSE_FORMATS = ["text", "list", "table", "json"] as const;

export type AiResponseFormat = (typeof AI_RESPONSE_FORMATS)[number];

const textPartSchema = z.object({
  type: z.string(),
  text: z.string().optional(),
});

const aiChatMessageSchema = z
  .object({
    role: z.enum(["user", "assistant"]),
    /** Plain-text content (supported for easy curl/testing). */
    content: z.string().max(20_000).optional(),
    /** AI SDK UI message parts. Only text parts are used in Step 1. */
    parts: z.array(textPartSchema).max(100).optional(),
  })
  .refine((message) => readMessageText(message).length > 0, {
    message: "Each message needs non-empty content or a text part",
  });

export type AiChatMessage = z.infer<typeof aiChatMessageSchema>;

export const aiChatRequestSchema = z.object({
  messages: z.array(aiChatMessageSchema).min(1).max(50),
  format: z.enum(AI_RESPONSE_FORMATS).optional(),
  thinking: z.boolean().optional(),
  /**
   * Reserved for conversation persistence / agent memory in a later step.
   * Accepted today so clients do not need to change their request shape.
   */
  sessionId: z.string().trim().min(1).max(128).optional(),
});

export type AiChatRequest = z.infer<typeof aiChatRequestSchema>;

/** Metric families the assistant can plot in an inline chart. */
export type TelemetryChartMetric =
  | "moisture"
  | "temperature"
  | "pump_state"
  | "valve_state"
  | "rain_state"
  | "rain_events"
  | "custom";

export type TelemetryChartType = "line" | "pie";

export type TelemetryChartValueKind = "numeric" | "state" | "count";

/** How numeric readings are grouped before plotting. */
export type TelemetryChartBucket = "raw" | "hour" | "day";

export interface TelemetryChartPoint {
  /** ISO-8601 UTC observation or bucket-start time. */
  at: string;
  /** Sensor reading, 0/1 state, or bucket count. */
  value: number;
  /** Exact display value, e.g. "42%", "OPEN", or "3 events". */
  label?: string;
}

export interface TelemetryChartSeries {
  deviceId: string;
  deviceName: string;
  deviceType: string;
  farmId: string;
  farmName: string;
  points: TelemetryChartPoint[];
}

/** One slice of a pie chart, with its exact formatted value. */
export interface TelemetryChartSlice {
  label: string;
  value: number;
  display: string;
}

/** Bounded, data-driven chart rendered by the assistant's chart card. */
export interface TelemetryChartData {
  generatedAt: string;
  metric: TelemetryChartMetric;
  metricLabel: string;
  valueKind: TelemetryChartValueKind;
  chartType: TelemetryChartType;
  bucket: TelemetryChartBucket;
  unit: string;
  filters: {
    farmId: string;
    farmName: string;
    deviceId: string | null;
    deviceName: string | null;
    from: string;
    to: string;
    include: "telemetry" | "all";
  };
  series: TelemetryChartSeries[];
  slices: TelemetryChartSlice[];
  pointCount: number;
  truncated: boolean;
  note: string;
  error?: string;
}

/** Extracts the text content of a user/assistant message. */
export function readMessageText(message: {
  content?: string;
  parts?: Array<{ type: string; text?: string }>;
}): string {
  const content = message.content?.trim();

  if (content) {
    return content;
  }

  return (message.parts ?? [])
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text?.trim() ?? "")
    .filter((part) => part.length > 0)
    .join("\n")
    .trim();
}
