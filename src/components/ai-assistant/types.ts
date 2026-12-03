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
  /**
   * Friendly text shown in the chat when `text` carries protocol details the
   * user should not see, such as single-use device confirmation IDs.
   */
  displayText?: string;
  reasoning: string;
  tools: ToolActivity[];
  /** A stream-level or request-level error shown inline with this message. */
  error?: string;
  /** True when the user stopped generation before it completed. */
  stopped?: boolean;
}

export type ConfirmationState = "confirmed" | "cancelled";

export interface SafetyConditionView {
  code: string;
  severity: "blocker" | "warning";
  message: string;
  messageTa: string | null;
  observedAt: string | null;
}

export interface SafetyStateView {
  state: string;
  active: boolean;
  stale: boolean;
  online: boolean;
  observedAt: string | null;
}

/** UI-safe subset of the structured safety result returned by AI tools. */
export interface SafetyView {
  allowed: boolean;
  blockers: SafetyConditionView[];
  warnings: SafetyConditionView[];
  currentState: SafetyStateView | null;
  checkedAt: string | null;
  rainDetected: boolean;
}

export interface SafetyNotice {
  toolCallId: string;
  tone: "blocked" | "warning" | "success" | "error";
  title: string;
  detail: string | null;
  deviceName: string | null;
  conditions: SafetyConditionView[];
}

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
  safety: SafetyView | null;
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

export interface AssistantFormatOption {
  value: AssistantFormat;
  label: string;
  description: string;
}

export type FarmReportExportFormat = "excel" | "pdf";

export interface FarmReportDownloadOutput {
  format?: FarmReportExportFormat;
  downloadUrl?: string;
  filename?: string;
  error?: string;
  filters?: {
    farmId: string;
    deviceId: string | null;
    from: string | null;
    to: string | null;
    include?: "telemetry" | "all";
  };
}

export const ASSISTANT_FORMAT_OPTIONS: readonly AssistantFormatOption[] = [
  { value: "text", label: "Text", description: "Conversational answer" },
  { value: "list", label: "List", description: "Bulleted findings" },
  { value: "table", label: "Table", description: "Rows and columns" },
  { value: "json", label: "JSON", description: "Raw structured data" },
];
