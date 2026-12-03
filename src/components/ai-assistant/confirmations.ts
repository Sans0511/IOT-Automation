import type {
  AssistantMessage,
  ConfirmationState,
  PendingConfirmation,
  SafetyConditionView,
  SafetyNotice,
  SafetyStateView,
  SafetyView,
  ToolActivity,
} from "./types";
import { isRecord } from "./utils";

/** Messages accepted by POST /api/ai/chat. */
export interface ApiChatMessage {
  role: "user" | "assistant";
  content: string;
}

/** Keeps each history entry inside the API's per-message size limit. */
function truncate(value: string, maxLength: number): string {
  return value.length > maxLength
    ? `${value.slice(0, maxLength)}\n[truncated]`
    : value;
}

function readTrimmedString(
  record: Record<string, unknown>,
  key: string,
): string | null {
  const value = record[key];
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function parseSafetyCondition(value: unknown): SafetyConditionView | null {
  if (!isRecord(value)) {
    return null;
  }

  const severity = value.severity;
  const code = readTrimmedString(value, "code");
  const message = readTrimmedString(value, "message");

  if (
    !code ||
    !message ||
    (severity !== "blocker" && severity !== "warning")
  ) {
    return null;
  }

  return {
    code,
    severity,
    message,
    messageTa: readTrimmedString(value, "messageTa"),
    observedAt: readTrimmedString(value, "observedAt"),
  };
}

function parseSafetyConditions(value: unknown): SafetyConditionView[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .slice(0, 10)
    .map(parseSafetyCondition)
    .filter((condition): condition is SafetyConditionView =>
      Boolean(condition),
    );
}

function parseSafetyState(value: unknown): SafetyStateView | null {
  if (!isRecord(value) || typeof value.state !== "string") {
    return null;
  }

  return {
    state: value.state,
    active: value.active === true,
    stale: value.stale === true,
    online: value.online === true,
    observedAt: readTrimmedString(value, "observedAt"),
  };
}

/** Validates the UI-safe subset of a structured safety result. */
export function parseSafetyView(value: unknown): SafetyView | null {
  if (!isRecord(value) || typeof value.allowed !== "boolean") {
    return null;
  }

  return {
    allowed: value.allowed,
    blockers: parseSafetyConditions(value.blockers),
    warnings: parseSafetyConditions(value.warnings),
    currentState: parseSafetyState(value.currentState),
    checkedAt: readTrimmedString(value, "checkedAt"),
    rainDetected: value.rainDetected === true,
  };
}

/**
 * Extracts a prepared (but not executed) command from a
 * `prepareDeviceCommand` tool output.
 */
export function parsePreparedConfirmation(
  tool: ToolActivity,
): PendingConfirmation | null {
  if (
    tool.toolName !== "prepareDeviceCommand" ||
    tool.state !== "output-available"
  ) {
    return null;
  }

  const output = tool.output;

  if (
    !isRecord(output) ||
    output.ok !== true ||
    output.status !== "confirmation_required"
  ) {
    return null;
  }

  const id = readTrimmedString(output, "confirmationId");
  const action = output.action;

  if (!id || !isRecord(action)) {
    return null;
  }

  const deviceId = readTrimmedString(action, "deviceId");
  const deviceName = readTrimmedString(action, "deviceName");
  const farmId = readTrimmedString(action, "farmId");
  const farmName = readTrimmedString(action, "farmName");
  const requestedState = action.requestedState;

  if (
    !deviceId ||
    !deviceName ||
    !farmId ||
    !farmName ||
    (requestedState !== "ON" && requestedState !== "OFF")
  ) {
    return null;
  }

  const safety = parseSafetyView(output.safety);
  const currentState =
    (isRecord(output.currentState)
      ? readTrimmedString(output.currentState, "state")
      : null) ??
    safety?.currentState?.state ??
    null;

  return {
    id,
    toolCallId: tool.toolCallId,
    deviceId,
    deviceName,
    deviceType: readTrimmedString(action, "deviceType") ?? "DEVICE",
    farmId,
    farmName,
    requestedState,
    requestedLabel:
      readTrimmedString(action, "requestedLabel") ??
      (requestedState === "ON" ? "turn on" : "turn off"),
    currentState,
    expiresAt: readTrimmedString(output, "expiresAt"),
    expiresInSeconds:
      typeof output.expiresInSeconds === "number"
        ? output.expiresInSeconds
        : null,
    cacheDegraded: output.cacheDegraded === true,
    safety,
  };
}

export function collectPendingConfirmations(
  message: AssistantMessage,
): PendingConfirmation[] {
  if (message.role !== "assistant") {
    return [];
  }

  return message.tools
    .map(parsePreparedConfirmation)
    .filter((confirmation): confirmation is PendingConfirmation =>
      Boolean(confirmation),
    );
}

/**
 * Extracts a compact user-facing notice for blocked commands, execution
 * failures, and successful executions that carried safety warnings.
 */
export function parseSafetyNotice(tool: ToolActivity): SafetyNotice | null {
  if (
    tool.state !== "output-available" ||
    (tool.toolName !== "prepareDeviceCommand" &&
      tool.toolName !== "confirmAndExecuteDeviceCommand")
  ) {
    return null;
  }

  const output = tool.output;

  if (!isRecord(output)) {
    return null;
  }

  const safety = parseSafetyView(output.safety);
  const action = isRecord(output.action) ? output.action : null;
  const device = isRecord(output.device) ? output.device : null;
  const deviceName =
    (action ? readTrimmedString(action, "deviceName") : null) ??
    (device ? readTrimmedString(device, "name") : null);
  const error = readTrimmedString(output, "error");
  const conditions = safety
    ? [...safety.blockers, ...safety.warnings]
    : [];

  const blocked =
    output.status === "blocked" || output.code === "SAFETY_BLOCKED";

  if (blocked) {
    return {
      toolCallId: tool.toolCallId,
      tone: "blocked",
      title: deviceName
        ? `Command blocked for ${deviceName}`
        : "Command blocked by safety checks",
      detail: error,
      deviceName,
      conditions,
    };
  }

  if (
    tool.toolName === "confirmAndExecuteDeviceCommand" &&
    output.ok === true &&
    output.status === "executed"
  ) {
    const warnings = safety?.warnings ?? [];

    return {
      toolCallId: tool.toolCallId,
      tone: warnings.length > 0 ? "warning" : "success",
      title:
        warnings.length > 0
          ? `Command sent with ${warnings.length} safety warning(s)`
          : "Command sent",
      detail: readTrimmedString(output, "message"),
      deviceName,
      conditions: warnings,
    };
  }

  if (
    tool.toolName === "confirmAndExecuteDeviceCommand" &&
    output.ok === false
  ) {
    return {
      toolCallId: tool.toolCallId,
      tone: "error",
      title: deviceName
        ? `Command failed for ${deviceName}`
        : "Command failed",
      detail: error,
      deviceName,
      conditions,
    };
  }

  return null;
}

/**
 * Protocol text sent to the API as the next user turn.
 *
 * This is intentionally hidden from the chat UI; the user sees a short
 * "Confirmed: ..." message instead. The exact IDs stay in the API history so
 * the assistant can execute the command without asking the user to copy them.
 */
export function confirmationToPrompt(
  confirmation: PendingConfirmation,
): string {
  const warnings = confirmation.safety?.warnings ?? [];

  return [
    `I explicitly confirm the prepared command: ${confirmation.requestedLabel} ${confirmation.deviceName} on ${confirmation.farmName}.`,
    `confirmationId: ${confirmation.id}`,
    `deviceId: ${confirmation.deviceId}`,
    `state: ${confirmation.requestedState}`,
    ...(warnings.length > 0
      ? [
          `Safety warnings acknowledged: ${warnings
            .map((warning) => warning.message)
            .join(" | ")}`,
        ]
      : []),
    "Execute it now with confirmAndExecuteDeviceCommand using these exact values.",
  ].join("\n");
}

/**
 * Converts UI messages back into the text-only history the stateless chat API
 * accepts. Pending confirmation ids are re-added as a compact note because the
 * API preserves only text parts across turns.
 */
export function buildApiHistory(
  messages: AssistantMessage[],
  confirmationStates: Record<string, ConfirmationState>,
): ApiChatMessage[] {
  const history: ApiChatMessage[] = [];

  for (const message of messages) {
    if (message.role === "user") {
      const content = truncate(message.text.trim(), 20_000);

      if (content) {
        history.push({ role: "user", content });
      }

      continue;
    }

    let content = truncate(message.text.trim(), 12_000);
    const notes: string[] = [];

    for (const tool of message.tools) {
      const confirmation = parsePreparedConfirmation(tool);

      if (
        !confirmation ||
        confirmationStates[confirmation.id] ||
        content.includes(confirmation.id)
      ) {
        continue;
      }

      notes.push(
        `[Pending device command: confirmationId=${confirmation.id}, deviceId=${confirmation.deviceId}, state=${confirmation.requestedState}, action=${confirmation.requestedLabel} ${confirmation.deviceName} on ${confirmation.farmName}. It has NOT been executed and is awaiting explicit user confirmation${
          confirmation.expiresAt ? ` (expires ${confirmation.expiresAt})` : ""
        }.${
          confirmation.safety?.warnings.length
            ? ` Safety warnings: ${confirmation.safety.warnings
                .map((warning) => warning.message)
                .join(" ")}`
            : ""
        }]`,
      );
    }

    if (notes.length > 0) {
      content = content ? `${content}\n\n${notes.join("\n")}` : notes.join("\n");
    }

    if (content) {
      history.push({ role: "assistant", content });
    }
  }

  // The API accepts at most 50 messages. Keep the recent window and start on a
  // user turn so the model always has a question to answer.
  const capped = history.slice(-40);

  while (capped.length > 0 && capped[0].role !== "user") {
    capped.shift();
  }

  return capped;
}
