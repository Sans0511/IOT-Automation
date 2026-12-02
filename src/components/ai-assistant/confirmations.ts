import type {
  AssistantMessage,
  ConfirmationState,
  PendingConfirmation,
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

  const currentState = isRecord(output.currentState)
    ? readTrimmedString(output.currentState, "state")
    : null;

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

/** Explicit confirmation text sent as the next user turn. */
export function confirmationToPrompt(
  confirmation: PendingConfirmation,
): string {
  return [
    `I explicitly confirm the prepared command: ${confirmation.requestedLabel} ${confirmation.deviceName} on ${confirmation.farmName}.`,
    `confirmationId: ${confirmation.id}`,
    `deviceId: ${confirmation.deviceId}`,
    `state: ${confirmation.requestedState}`,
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
        }.]`,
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
