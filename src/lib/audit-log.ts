import type { Prisma, Role } from "@prisma/client";
import { logWarn } from "./logger";
import { prisma } from "./prisma";

/** Audit writes are best-effort and must never hold a request open indefinitely. */
const AUDIT_WRITE_TIMEOUT_MS = 2_000;
const MAX_STRING_LENGTH = 500;
const MAX_ARRAY_ITEMS = 10;
const MAX_OBJECT_KEYS = 20;
const MAX_JSON_DEPTH = 4;
const MAX_JSON_NODES = 100;
const OBJECT_ID_PATTERN = /^[a-f\d]{24}$/i;

const SENSITIVE_KEY_PATTERN =
  /(password|passwd|secret|authorization|cookie|credential|private[_-]?key|api[_-]?key|confirmation[_-]?id|access[_-]?token|refresh[_-]?token|id[_-]?token|(^|[_-])token($|[_-]))/i;
const URL_CREDENTIALS_PATTERN =
  /\b([a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:)([^@\s/]+)@/gi;
const BEARER_TOKEN_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const JWT_PATTERN =
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const SENSITIVE_QUERY_PATTERN =
  /([?&](?:token|access_token|refresh_token|api_key|apikey|key|secret|password)=)[^&#\s]+/gi;

export type AuditActorType = "USER" | "SYSTEM";
export type AuditOutcome = "success" | "failure" | "error";
export type AuditSource =
  | "AI_CHAT"
  | "AI_TOOL"
  | "AI_CONTROL"
  | "HTTP_DEVICE_COMMAND";

export interface AuditLogInput {
  actorType?: AuditActorType;
  userId?: string | null;
  userEmail?: string | null;
  userRole?: Role | null;
  sessionId?: string | null;
  requestId?: string | null;
  source: AuditSource | string;
  action: string;
  toolName?: string | null;
  farmId?: string | null;
  deviceId?: string | null;
  outcome: AuditOutcome;
  summary?: string | null;
  input?: unknown;
  context?: unknown;
  errorCode?: string | null;
  errorMessage?: string | null;
  durationMs?: number | null;
  createdAt?: Date;
}

export interface AuditScope {
  farmId: string | null;
  deviceId: string | null;
}

export interface ToolAuditSummary extends AuditScope {
  outcome: AuditOutcome;
  summary: string;
  errorCode: string | null;
  errorMessage: string | null;
}

export type AuditWriter = (
  data: Prisma.AuditLogCreateInput,
) => Promise<unknown>;

export interface AuditWriteOptions {
  writer?: AuditWriter;
  timeoutMs?: number;
}

type AuditJsonValue =
  | string
  | number
  | boolean
  | null
  | AuditJsonValue[]
  | { [key: string]: AuditJsonValue };

interface SanitizeState {
  nodes: number;
  seen: WeakSet<object>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function truncate(value: string, maxLength = MAX_STRING_LENGTH): string {
  if (value.length <= maxLength) {
    return value;
  }

  return `${value.slice(0, Math.max(0, maxLength - 3))}...`;
}

function redactSensitiveText(value: string): string {
  return value
    .replace(URL_CREDENTIALS_PATTERN, "$1[REDACTED]@")
    .replace(BEARER_TOKEN_PATTERN, "Bearer [REDACTED]")
    .replace(JWT_PATTERN, "[REDACTED]")
    .replace(SENSITIVE_QUERY_PATTERN, "$1[REDACTED]");
}

function cleanString(
  value: string,
  maxLength = MAX_STRING_LENGTH,
): string {
  return truncate(redactSensitiveText(value), maxLength);
}

function errorText(error: unknown): string {
  return cleanString(error instanceof Error ? error.message : String(error));
}

function objectIdOrNull(value: string | null | undefined): string | null {
  return value && OBJECT_ID_PATTERN.test(value) ? value : null;
}

function nonEmptyString(
  value: string | null | undefined,
  maxLength = MAX_STRING_LENGTH,
): string | null {
  const trimmed = value?.trim();
  return trimmed ? cleanString(trimmed, maxLength) : null;
}

function sanitizeJson(
  value: unknown,
  depth: number,
  state: SanitizeState,
): AuditJsonValue {
  if (state.nodes >= MAX_JSON_NODES) {
    return "[TRUNCATED]";
  }

  state.nodes += 1;

  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value === "string") {
    return cleanString(value);
  }

  if (typeof value === "number") {
    return Number.isFinite(value) ? value : String(value);
  }

  if (typeof value === "boolean") {
    return value;
  }

  if (typeof value === "bigint") {
    return value.toString();
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (value instanceof Error) {
    return {
      name: truncate(value.name, 80),
      message: truncate(value.message),
    };
  }

  if (typeof value !== "object") {
    return truncate(String(value));
  }

  if (state.seen.has(value)) {
    return "[CIRCULAR]";
  }

  if (depth >= MAX_JSON_DEPTH) {
    return "[TRUNCATED]";
  }

  state.seen.add(value);

  try {
    if (Array.isArray(value)) {
      const items = value
        .slice(0, MAX_ARRAY_ITEMS)
        .map((item) => sanitizeJson(item, depth + 1, state));

      if (value.length > MAX_ARRAY_ITEMS) {
        items.push("[TRUNCATED]");
      }

      return items;
    }

    const entries = Object.entries(value).slice(0, MAX_OBJECT_KEYS);
    const result: Record<string, AuditJsonValue> = {};

    for (const [key, item] of entries) {
      const safeKey = truncate(key, 80);
      result[safeKey] = SENSITIVE_KEY_PATTERN.test(key)
        ? "[REDACTED]"
        : sanitizeJson(item, depth + 1, state);
    }

    if (Object.keys(value).length > MAX_OBJECT_KEYS) {
      result.__truncated = "[TRUNCATED]";
    }

    return result;
  } finally {
    state.seen.delete(value);
  }
}

/** Converts arbitrary audit context into bounded JSON without secrets or cycles. */
export function sanitizeAuditJson(value: unknown): AuditJsonValue {
  return sanitizeJson(value, 0, {
    nodes: 0,
    seen: new WeakSet<object>(),
  });
}

/** Builds the exact Prisma payload so formatting can be tested without a DB. */
export function buildAuditLogData(
  input: AuditLogInput,
): Prisma.AuditLogCreateInput {
  const duration =
    typeof input.durationMs === "number" && Number.isFinite(input.durationMs)
      ? Math.max(0, Math.min(24 * 60 * 60 * 1_000, Math.round(input.durationMs)))
      : null;
  const sanitizedInput =
    input.input === undefined ? undefined : sanitizeAuditJson(input.input);
  const sanitizedContext =
    input.context === undefined ? undefined : sanitizeAuditJson(input.context);

  return {
    createdAt: input.createdAt ?? new Date(),
    actorType: input.actorType ?? (input.userId ? "USER" : "SYSTEM"),
    userId: objectIdOrNull(input.userId),
    userEmail: nonEmptyString(input.userEmail, 320),
    userRole: input.userRole ?? null,
    sessionId: nonEmptyString(input.sessionId, 200),
    requestId: nonEmptyString(input.requestId, 200),
    source: cleanString(input.source, 80),
    action: cleanString(input.action, 120),
    toolName: nonEmptyString(input.toolName, 120),
    farmId: objectIdOrNull(input.farmId),
    deviceId: objectIdOrNull(input.deviceId),
    outcome: input.outcome,
    summary: nonEmptyString(input.summary),
    ...(sanitizedInput === undefined
      ? {}
      : { input: sanitizedInput as Prisma.InputJsonValue }),
    ...(sanitizedContext === undefined
      ? {}
      : { context: sanitizedContext as Prisma.InputJsonValue }),
    errorCode: nonEmptyString(input.errorCode, 80),
    errorMessage: nonEmptyString(input.errorMessage),
    durationMs: duration,
  };
}

const defaultWriter: AuditWriter = (data) =>
  prisma.auditLog.create({ data });

function withAuditTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Audit log write timed out after ${ms}ms`));
    }, ms);

    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Persists one audit entry without allowing audit/DB failures to bubble into
 * the caller's primary request, MQTT publish, or AI stream.
 */
export async function recordAuditLog(
  input: AuditLogInput,
  options: AuditWriteOptions = {},
): Promise<boolean> {
  const writer = options.writer ?? defaultWriter;
  const timeoutMs =
    typeof options.timeoutMs === "number" &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? options.timeoutMs
      : AUDIT_WRITE_TIMEOUT_MS;

  try {
    await withAuditTimeout(writer(buildAuditLogData(input)), timeoutMs);
    return true;
  } catch (error) {
    logWarn("audit_log_write_failed", {
      source: cleanString(input.source, 80),
      action: cleanString(input.action, 120),
      outcome: input.outcome,
      userId: input.userId ?? null,
      farmId: input.farmId ?? null,
      deviceId: input.deviceId ?? null,
      error: errorText(error),
    });

    return false;
  }
}

function firstObjectId(
  value: unknown,
  key: "farmId" | "deviceId",
  depth: number,
  seen: WeakSet<object>,
  counter: { visited: number },
): string | null {
  if (counter.visited >= MAX_JSON_NODES) {
    return null;
  }

  if (Array.isArray(value)) {
    counter.visited += 1;

    for (const item of value.slice(0, MAX_ARRAY_ITEMS)) {
      const found = firstObjectId(item, key, depth + 1, seen, counter);

      if (found) {
        return found;
      }
    }

    return null;
  }

  if (!isRecord(value) || depth > MAX_JSON_DEPTH) {
    return null;
  }

  if (seen.has(value)) {
    return null;
  }

  seen.add(value);
  counter.visited += 1;

  try {
    const direct = value[key];

    if (typeof direct === "string" && OBJECT_ID_PATTERN.test(direct)) {
      return direct;
    }

    for (const [entryKey, entryValue] of Object.entries(value).slice(
      0,
      MAX_OBJECT_KEYS,
    )) {
      if (entryKey === key) {
        continue;
      }

      const found = firstObjectId(
        entryValue,
        key,
        depth + 1,
        seen,
        counter,
      );

      if (found) {
        return found;
      }
    }

    return null;
  } finally {
    seen.delete(value);
  }
}

/** Finds the first farm/device id without depending on one tool's output shape. */
export function extractAuditScope(...values: unknown[]): AuditScope {
  const seen = new WeakSet<object>();

  return {
    farmId: firstObjectId(values, "farmId", 0, seen, { visited: 0 }),
    deviceId: firstObjectId(values, "deviceId", 0, seen, { visited: 0 }),
  };
}

const TOOL_LABELS: Record<string, string> = {
  getDevicesOverview: "Device overview",
  getLatestTelemetry: "Latest telemetry",
  getHistoricalSummary: "Historical summary",
  getRecentAlerts: "Recent alerts",
  prepareDeviceCommand: "Device command preparation",
  confirmAndExecuteDeviceCommand: "Device command execution",
};

/**
 * Summarizes a tool call for audit storage. Inputs/outputs are sanitized later;
 * this only chooses a bounded, human-readable outcome and scope.
 */
export function summarizeToolExecution(
  toolName: string,
  input: unknown,
  output: unknown,
  error?: unknown,
): ToolAuditSummary {
  const label = TOOL_LABELS[toolName] ?? toolName;
  const scope = extractAuditScope(input, output);
  const result = isRecord(output) ? output : null;

  if (error !== undefined) {
    return {
      ...scope,
      outcome: "error",
      summary: `${label} failed`,
      errorCode: "TOOL_ERROR",
      errorMessage: errorText(error),
    };
  }

  if (result?.ok === false) {
    const code =
      typeof result.code === "string" ? truncate(result.code, 80) : null;
    const message =
      typeof result.error === "string" ? truncate(result.error) : null;

    return {
      ...scope,
      outcome: "failure",
      summary: `${label} rejected`,
      errorCode: code,
      errorMessage: message,
    };
  }

  return {
    ...scope,
    outcome: "success",
    summary: `${label} completed`,
    errorCode: null,
    errorMessage: null,
  };
}
