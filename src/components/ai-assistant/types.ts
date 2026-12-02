import type { AiResponseFormat } from "@/ai/types";

export type AssistantFormat = AiResponseFormat;

export type AssistantRole = "user" | "assistant";

export type ToolState =
  | "input-streaming"
  | "input-available"
  | "output-available"
  | "output-error"
  | "output-denied";

export interface ToolActivity {
  toolCallId: string;
  toolName: string;
  state: ToolState;
  input?: unknown;
  output?: unknown;
  errorText?: string;
}

export interface AssistantMessage {
  id: string;
  role: AssistantRole;
  text: string;
  reasoning: string;
  tools: ToolActivity[];
  /** A stream-level or request-level error shown inline with this message. */
  error?: string;
  /** True when the user stopped generation before it completed. */
  stopped?: boolean;
}

export type ConfirmationState = "confirmed" | "cancelled";

export interface PendingConfirmation {
  /** Short-lived, single-use token returned by prepareDeviceCommand. */
  id: string;
  toolCallId: string;
  deviceId: string;
  deviceName: string;
  deviceType: string;
  farmId: string;
  farmName: string;
  requestedState: "ON" | "OFF";
  requestedLabel: string;
  currentState: string | null;
  expiresAt: string | null;
  expiresInSeconds: number | null;
  cacheDegraded: boolean;
}

export interface AssistantQuota {
  limit: number;
  remaining: number;
  /** ISO-8601 UTC instant when the daily counter resets. */
  resetAt: string | null;
  /** True when Redis was unavailable and the quota guard failed open. */
  degraded: boolean;
}

export interface AssistantErrorInfo {
  message: string;
  hint?: string;
  retryable: boolean;
}

export interface AssistantFormatOption {
  value: AssistantFormat;
  label: string;
  description: string;
}

export const ASSISTANT_FORMAT_OPTIONS: readonly AssistantFormatOption[] = [
  { value: "text", label: "Text", description: "Conversational answer" },
  { value: "list", label: "List", description: "Bulleted findings" },
  { value: "table", label: "Table", description: "Rows and columns" },
  { value: "json", label: "JSON", description: "Raw structured data" },
];
