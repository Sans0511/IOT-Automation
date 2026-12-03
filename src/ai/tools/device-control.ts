import { tool } from "ai";
import { z } from "zod";
import {
  consumeDeviceCommandConfirmation,
  createDeviceCommandConfirmation,
} from "@/ai/device-confirmations";
import { errorMessage } from "@/ai/utils";
import { canAccessOwner, type AuthenticatedUser } from "@/lib/api-auth";
import {
  isControllableDeviceType,
  type DeviceCommand,
} from "@/lib/device-control";
import { evaluateConfirmationGate } from "@/lib/device-confirmation-gate";
import { recordAuditLog } from "@/lib/audit-log";
import {
  buildSafetyAuditContext,
  evaluateDeviceSafety,
  firstSafetyMessage,
} from "@/lib/device-safety";
import { loadDeviceSafetyCache } from "@/lib/device-safety-cache";
import { persistDeviceStatusHistory } from "@/lib/device-history";
import { COMMAND_STATUS_FRESH_MS, millisecondsToSeconds } from "@/lib/freshness";
import { logError, logWarn } from "@/lib/logger";
import { sendDeviceCommand } from "@/lib/mqttClient";
import { prisma } from "@/lib/prisma";
import { cacheDeviceStatus, publishDeviceStatus } from "@/lib/redis";
import type { DeviceMessageEnvelope } from "@/lib/telemetry";

const objectIdSchema = z
  .string()
  .regex(/^[a-f\d]{24}$/i, "Must be a 24-character MongoDB ObjectId");

const commandStateSchema = z
  .enum(["ON", "OFF"])
  .describe('Desired actuator state: "ON" or "OFF".');

const confirmationIdSchema = z
  .string()
  .min(1)
  .max(128)
  .describe("Confirmation id returned by prepareDeviceCommand.");

interface ControlToolContext {
  user: AuthenticatedUser;
  requestId: string;
  sessionId?: string | null;
}

function auditActor(user: AuthenticatedUser, context: ControlToolContext) {
  return {
    actorType: "USER" as const,
    userId: user.id,
    userEmail: user.email,
    userRole: user.role,
    sessionId: context.sessionId ?? null,
    requestId: context.requestId,
  };
}

interface ControllableDevice {
  id: string;
  name: string;
  type: string;
  farmId: string;
  farm: { id: string; name: string; location: string; ownerId: string };
}

function isDeviceCommand(value: string): value is DeviceCommand {
  return value === "ON" || value === "OFF";
}

function commandLabel(state: DeviceCommand, deviceType: string): string {
  const isValve =
    deviceType === "SOLENOID_VALVE" || deviceType === "VALVE";

  if (isValve) {
    return state === "ON" ? "open" : "close";
  }

  return state === "ON" ? "turn on" : "turn off";
}

function blockedCommandResult(
  safety: ReturnType<typeof evaluateDeviceSafety>,
  device: ControllableDevice,
  confirmationConsumed: boolean,
) {
  return {
    ok: false as const,
    status: "blocked" as const,
    code: "SAFETY_BLOCKED" as const,
    error: `Command blocked by safety checks: ${
      firstSafetyMessage(safety) ?? "the device is not safe to control."
    } Nothing was executed.`,
    confirmationConsumed,
    device: {
      id: device.id,
      name: device.name,
      type: device.type,
      farmId: device.farmId,
      farmName: device.farm.name,
    },
    action: {
      deviceId: device.id,
      deviceName: device.name,
      deviceType: device.type,
      farmId: device.farmId,
      farmName: device.farm.name,
      requestedState: safety.command,
      requestedLabel: commandLabel(safety.command, device.type),
    },
    requestedState: safety.command,
    currentState: safety.currentState,
    safety,
  };
}

/**
 * Records a rejected or abandoned confirmation attempt with the command
 * action. The confirmation token itself is never written to the audit log.
 */
async function recordExecutionRejection(
  user: AuthenticatedUser,
  context: ControlToolContext,
  {
    code,
    error,
    farmId = null,
    deviceId = null,
    state = null,
    details,
    durationMs,
  }: {
    code: string;
    error: string;
    farmId?: string | null;
    deviceId?: string | null;
    state?: DeviceCommand | null;
    details?: unknown;
    durationMs?: number;
  },
): Promise<void> {
  await recordAuditLog({
    ...auditActor(user, context),
    source: "AI_CONTROL",
    action: "device.command",
    toolName: "confirmAndExecuteDeviceCommand",
    farmId,
    deviceId,
    outcome: "failure",
    summary: `Device command execution rejected: ${code}`,
    input: { deviceId, state },
    context: details,
    errorCode: code,
    errorMessage: error,
    durationMs,
  });
}

async function findControllableDevice(
  user: AuthenticatedUser,
  deviceId: string,
): Promise<
  | { ok: true; device: ControllableDevice }
  | { ok: false; error: string; code: "NOT_FOUND" | "FORBIDDEN" | "NOT_CONTROLLABLE" }
> {
  const device = await prisma.device.findUnique({
    where: { id: deviceId },
    select: {
      id: true,
      name: true,
      type: true,
      farmId: true,
      farm: { select: { id: true, name: true, location: true, ownerId: true } },
    },
  });

  if (!device) {
    return {
      ok: false,
      code: "NOT_FOUND",
      error: "Device not found or you do not have access to it.",
    };
  }

  if (!canAccessOwner(user, device.farm.ownerId)) {
    return {
      ok: false,
      code: "FORBIDDEN",
      error: "Device not found or you do not have access to it.",
    };
  }

  if (!isControllableDeviceType(device.type)) {
    return {
      ok: false,
      code: "NOT_CONTROLLABLE",
      error: `Device "${device.name}" (${device.type}) is not a controllable pump or valve.`,
    };
  }

  return { ok: true, device };
}

/**
 * Mirrors the optimistic status update used by the device command HTTP route so
 * the dashboard reflects the new actuator state immediately.
 */
async function cacheOptimisticCommandStatus(
  device: ControllableDevice,
  command: DeviceCommand,
): Promise<void> {
  const isValve =
    device.type === "SOLENOID_VALVE" || device.type === "VALVE";
  const statusEnvelope: DeviceMessageEnvelope = {
    farmId: device.farmId,
    deviceId: device.id,
    kind: "status",
    payload: {
      state: "ONLINE",
      source: "command",
      [isValve ? "valveOpen" : "pumpOn"]: command === "ON",
    },
    topic: `farm/${device.farmId}/device/${device.id}/status`,
    receivedAt: new Date().toISOString(),
  };

  await cacheDeviceStatus(
    statusEnvelope,
    millisecondsToSeconds(COMMAND_STATUS_FRESH_MS),
  );
  await publishDeviceStatus(statusEnvelope);

  try {
    await persistDeviceStatusHistory(statusEnvelope);
  } catch (error) {
    logWarn("ai_device_command_history_persist_failed", {
      deviceId: device.id,
      farmId: device.farmId,
      error: errorMessage(error),
    });
  }
}

/**
 * Control tools are created per request so they inherit user scope and the
 * current request id. The request id prevents prepare+execute in one model turn.
 */
export function createDeviceControlTools(context: ControlToolContext) {
  const { user, requestId } = context;

  return {
    prepareDeviceCommand: tool({
      description:
        "Prepare a controllable pump/valve command for explicit user confirmation. This tool NEVER executes MQTT commands. Use it first when a user asks to turn a pump/valve ON or OFF. It validates access, checks the device is controllable, runs pre-execution safety checks (offline, stale/no-data, active rain, redundant state), reads current cached status, and returns either a short-lived confirmationId with warnings or a blocked safety result. If blocked, do not execute; explain the blockers to the user. If allowed, clearly ask the user to confirm the exact action and mention any warnings.",
      inputSchema: z.object({
        deviceId: objectIdSchema.describe(
          "The controllable device id to prepare a command for.",
        ),
        state: commandStateSchema,
      }),
      execute: async ({ deviceId, state }) => {
        if (!isDeviceCommand(state)) {
          return { ok: false, error: "State must be ON or OFF." };
        }

        const found = await findControllableDevice(user, deviceId);

        if (!found.ok) {
          await recordAuditLog({
            ...auditActor(user, context),
            source: "AI_CONTROL",
            action: "device.command.prepare",
            toolName: "prepareDeviceCommand",
            deviceId,
            outcome: "failure",
            summary: "Device command preparation rejected",
            input: { deviceId, state },
            errorCode: found.code,
            errorMessage: found.error,
          });

          return { ok: false, code: found.code, error: found.error };
        }

        const { device } = found;
        const cached = await loadDeviceSafetyCache(device.farmId, device.id);
        const safety = evaluateDeviceSafety({
          device,
          command: state,
          status: cached.status,
          telemetry: cached.telemetry,
          rainDevices: cached.rainDevices,
        });

        if (!safety.allowed) {
          const reason = firstSafetyMessage(safety);

          await recordAuditLog({
            ...auditActor(user, context),
            source: "AI_CONTROL",
            action: "device.command.prepare",
            toolName: "prepareDeviceCommand",
            farmId: device.farmId,
            deviceId: device.id,
            outcome: "failure",
            summary: `Blocked ${commandLabel(state, device.type)} for ${device.name}: ${reason ?? "safety check failed"}`,
            input: { deviceId, state },
            context: {
              deviceName: device.name,
              deviceType: device.type,
              farmName: device.farm.name,
              cacheDegraded: cached.cacheDegraded,
              safety: buildSafetyAuditContext(safety),
            },
            errorCode: "SAFETY_BLOCKED",
            errorMessage: reason,
          });

          return blockedCommandResult(safety, device, false);
        }

        let confirmation;

        try {
          confirmation = await createDeviceCommandConfirmation({
            userId: user.id,
            farmId: device.farmId,
            deviceId: device.id,
            state,
            createdInRequestId: requestId,
          });
        } catch (error) {
          logError("ai_device_command_prepare_failed", {
            userId: user.id,
            deviceId: device.id,
            error: errorMessage(error),
          });

          await recordAuditLog({
            ...auditActor(user, context),
            source: "AI_CONTROL",
            action: "device.command.prepare",
            toolName: "prepareDeviceCommand",
            farmId: device.farmId,
            deviceId: device.id,
            outcome: "error",
            summary: "Device command preparation failed",
            input: { deviceId, state },
            context: {
              deviceName: device.name,
              deviceType: device.type,
              safety: buildSafetyAuditContext(safety),
            },
            errorCode: "CONFIRMATION_UNAVAILABLE",
            errorMessage: errorMessage(error),
          });

          return {
            ok: false,
            code: "CONFIRMATION_UNAVAILABLE",
            error:
              "Could not create a confirmation request because the confirmation store is unavailable. Do not execute the command.",
          };
        }

        await recordAuditLog({
          ...auditActor(user, context),
          source: "AI_CONTROL",
          action: "device.command.prepare",
          toolName: "prepareDeviceCommand",
          farmId: device.farmId,
          deviceId: device.id,
          outcome: "success",
          summary: `Prepared ${commandLabel(state, device.type)} for ${device.name}${
            safety.warnings.length > 0
              ? ` with ${safety.warnings.length} safety warning(s)`
              : ""
          }`,
          input: { deviceId, state },
          context: {
            deviceName: device.name,
            deviceType: device.type,
            farmName: device.farm.name,
            cacheDegraded: cached.cacheDegraded,
            safety: buildSafetyAuditContext(safety),
          },
        });

        return {
          ok: true,
          status: "confirmation_required",
          confirmationId: confirmation.id,
          expiresAt: confirmation.expiresAt,
          expiresInSeconds: confirmation.ttlSeconds,
          action: {
            deviceId: device.id,
            deviceName: device.name,
            deviceType: device.type,
            farmId: device.farmId,
            farmName: device.farm.name,
            requestedState: state,
            requestedLabel: commandLabel(state, device.type),
          },
          currentState: safety.currentState,
          cacheDegraded: cached.cacheDegraded,
          safety,
        };
      },
    }),

    confirmAndExecuteDeviceCommand: tool({
      description:
        "Execute a previously prepared device command ONLY after the user has explicitly confirmed. Requires the confirmationId, deviceId, and state from prepareDeviceCommand. This tool verifies the confirmation token belongs to the current user, has not expired, was not created in the same request, re-checks ownership, device type, and live safety conditions, then sends the MQTT command and consumes the token so it cannot be replayed. It can return status blocked if conditions changed; report the blockers and do not retry the consumed confirmation.",
      inputSchema: z.object({
        confirmationId: confirmationIdSchema,
        deviceId: objectIdSchema.describe(
          "Device id from the prepared confirmation; must match exactly.",
        ),
        state: commandStateSchema.describe(
          "State from the prepared confirmation; must match exactly.",
        ),
      }),
      execute: async ({ confirmationId, deviceId, state }) => {
        const startedAt = Date.now();
        const confirmation =
          await consumeDeviceCommandConfirmation(confirmationId);

        if (!confirmation) {
          const error =
            "Confirmation is missing, expired, already used, or could not be validated. Prepare the command again and ask the user to confirm.";

          await recordExecutionRejection(user, context, {
            code: "CONFIRMATION_INVALID",
            error,
            deviceId,
            state,
            details: { reason: "missing_expired_or_used" },
            durationMs: Date.now() - startedAt,
          });

          return {
            ok: false,
            code: "CONFIRMATION_INVALID",
            error,
          };
        }

        const gate = evaluateConfirmationGate({
          confirmation,
          userId: user.id,
          requestId,
          requestedDeviceId: deviceId,
          requestedState: state,
        });

        if (!gate.ok) {
          await recordExecutionRejection(user, context, {
            code: gate.code,
            error: gate.error,
            farmId: confirmation.farmId,
            deviceId: confirmation.deviceId,
            state: confirmation.state,
            details: {
              reason: gate.code,
              requestedDeviceId: deviceId,
              requestedState: state,
            },
            durationMs: Date.now() - startedAt,
          });

          return {
            ok: false,
            code: gate.code,
            error: gate.error,
          };
        }

        const found = await findControllableDevice(user, confirmation.deviceId);

        if (!found.ok) {
          await recordExecutionRejection(user, context, {
            code: found.code,
            error: found.error,
            farmId: confirmation.farmId,
            deviceId: confirmation.deviceId,
            state: confirmation.state,
            details: { reason: "device_unavailable" },
            durationMs: Date.now() - startedAt,
          });

          return {
            ok: false,
            code: found.code,
            error: found.error,
            confirmationConsumed: true,
          };
        }

        const { device } = found;

        if (
          device.farmId !== confirmation.farmId ||
          device.id !== confirmation.deviceId
        ) {
          const error =
            "The device no longer matches the prepared confirmation. Prepare the command again.";

          await recordExecutionRejection(user, context, {
            code: "DEVICE_CHANGED",
            error,
            farmId: device.farmId,
            deviceId: device.id,
            state: confirmation.state,
            details: {
              reason: "device_changed",
              confirmedFarmId: confirmation.farmId,
              confirmedDeviceId: confirmation.deviceId,
            },
            durationMs: Date.now() - startedAt,
          });

          return {
            ok: false,
            code: "DEVICE_CHANGED",
            error,
            confirmationConsumed: true,
          };
        }

        const cached = await loadDeviceSafetyCache(device.farmId, device.id);
        const safety = evaluateDeviceSafety({
          device,
          command: confirmation.state,
          status: cached.status,
          telemetry: cached.telemetry,
          rainDevices: cached.rainDevices,
        });

        if (!safety.allowed) {
          const reason = firstSafetyMessage(safety);

          await recordAuditLog({
            ...auditActor(user, context),
            source: "AI_CONTROL",
            action: "device.command",
            toolName: "confirmAndExecuteDeviceCommand",
            farmId: device.farmId,
            deviceId: device.id,
            outcome: "failure",
            summary: `Blocked ${commandLabel(confirmation.state, device.type)} for ${device.name}: ${reason ?? "safety check failed"}`,
            input: { deviceId, state: confirmation.state },
            context: {
              deviceName: device.name,
              deviceType: device.type,
              farmName: device.farm.name,
              confirmationConsumed: true,
              mqttPublished: false,
              cacheDegraded: cached.cacheDegraded,
              safety: buildSafetyAuditContext(safety),
            },
            errorCode: "SAFETY_BLOCKED",
            errorMessage: reason,
            durationMs: Date.now() - startedAt,
          });

          return blockedCommandResult(safety, device, true);
        }

        try {
          await sendDeviceCommand(device.farmId, device.id, {
            state: confirmation.state,
          });
        } catch (error) {
          logError("ai_device_command_execute_failed", {
            userId: user.id,
            deviceId: device.id,
            farmId: device.farmId,
            state: confirmation.state,
            confirmationId,
            error: errorMessage(error),
          });

          await recordAuditLog({
            ...auditActor(user, context),
            source: "AI_CONTROL",
            action: "device.command",
            toolName: "confirmAndExecuteDeviceCommand",
            farmId: device.farmId,
            deviceId: device.id,
            outcome: "error",
            summary: `MQTT publish failed for ${device.name}`,
            input: { deviceId, state: confirmation.state },
            context: {
              deviceName: device.name,
              deviceType: device.type,
              confirmationConsumed: true,
              mqttPublished: false,
              safety: buildSafetyAuditContext(safety),
            },
            errorCode: "MQTT_PUBLISH_FAILED",
            errorMessage: errorMessage(error),
          });

          return {
            ok: false,
            code: "EXECUTION_FAILED",
            error:
              "The confirmation was valid, but the MQTT command could not be sent. The confirmation has been consumed; prepare a new command before retrying.",
            confirmationConsumed: true,
            device: {
              id: device.id,
              name: device.name,
              type: device.type,
              farmId: device.farmId,
              farmName: device.farm.name,
            },
            requestedState: confirmation.state,
            safety,
          };
        }

        let statusCached = true;

        try {
          await cacheOptimisticCommandStatus(device, confirmation.state);
        } catch (error) {
          // The MQTT command already went out; only the dashboard cache failed.
          statusCached = false;
          logWarn("ai_device_command_status_cache_failed", {
            userId: user.id,
            deviceId: device.id,
            farmId: device.farmId,
            error: errorMessage(error),
          });
        }

        await recordAuditLog({
          ...auditActor(user, context),
          source: "AI_CONTROL",
          action: "device.command",
          toolName: "confirmAndExecuteDeviceCommand",
          farmId: device.farmId,
          deviceId: device.id,
          outcome: "success",
          summary: `Sent ${commandLabel(confirmation.state, device.type)} to ${device.name}`,
          input: { deviceId, state: confirmation.state },
          context: {
            deviceName: device.name,
            deviceType: device.type,
            farmName: device.farm.name,
            confirmationConsumed: true,
            mqttPublished: true,
            statusCached,
            safety: buildSafetyAuditContext(safety),
          },
          durationMs: Date.now() - startedAt,
        });

        return {
          ok: true,
          status: "executed",
          confirmationConsumed: true,
          statusCached,
          executedAt: new Date().toISOString(),
          device: {
            id: device.id,
            name: device.name,
            type: device.type,
            farmId: device.farmId,
            farmName: device.farm.name,
          },
          requestedState: confirmation.state,
          currentState: safety.currentState,
          safety,
          message: `Command sent: ${commandLabel(confirmation.state, device.type)} ${device.name}.`,
        };
      },
    }),
  };
}

export type DeviceControlTools = ReturnType<typeof createDeviceControlTools>;
