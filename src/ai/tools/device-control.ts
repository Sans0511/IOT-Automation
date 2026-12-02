import { tool } from "ai";
import { z } from "zod";
import {
  consumeDeviceCommandConfirmation,
  createDeviceCommandConfirmation,
} from "@/ai/device-confirmations";
import { errorMessage, withTimeout } from "@/ai/utils";
import { canAccessOwner, type AuthenticatedUser } from "@/lib/api-auth";
import {
  isControllableDeviceType,
  type DeviceCommand,
} from "@/lib/device-control";
import { recordAuditLog } from "@/lib/audit-log";
import { persistDeviceStatusHistory } from "@/lib/device-history";
import { COMMAND_STATUS_FRESH_MS, millisecondsToSeconds } from "@/lib/freshness";
import { logError, logWarn } from "@/lib/logger";
import { sendDeviceCommand } from "@/lib/mqttClient";
import { prisma } from "@/lib/prisma";
import {
  cacheDeviceStatus,
  getRedis,
  publishDeviceStatus,
} from "@/lib/redis";
import {
  deviceMessageKey,
  parseDeviceMessageEnvelope,
  resolveDeviceRuntimeStatus,
  type DeviceMessageEnvelope,
} from "@/lib/telemetry";

const REDIS_TIMEOUT_MS = 2_000;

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

async function readLatestDeviceMessage(
  farmId: string,
  deviceId: string,
): Promise<{
  status: DeviceMessageEnvelope | null;
  telemetry: DeviceMessageEnvelope | null;
  cacheDegraded: boolean;
}> {
  try {
    const values = await withTimeout(
      (async () => {
        const redis = await getRedis();
        return redis.mGet([
          deviceMessageKey(farmId, deviceId, "status"),
          deviceMessageKey(farmId, deviceId, "telemetry"),
        ]);
      })(),
      REDIS_TIMEOUT_MS,
      "AI device control cache read",
    );

    return {
      status: values[0] ? parseDeviceMessageEnvelope(values[0]) : null,
      telemetry: values[1] ? parseDeviceMessageEnvelope(values[1]) : null,
      cacheDegraded: false,
    };
  } catch (error) {
    logWarn("ai_device_control_cache_unavailable", {
      error: errorMessage(error),
      farmId,
      deviceId,
    });

    return { status: null, telemetry: null, cacheDegraded: true };
  }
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

function summarizeCurrentState(
  device: ControllableDevice,
  status: DeviceMessageEnvelope | null,
  telemetry: DeviceMessageEnvelope | null,
) {
  const runtime = resolveDeviceRuntimeStatus(device.type, status, telemetry);

  return {
    state: runtime.state,
    active: runtime.active,
    stale: runtime.stale,
    online: runtime.online,
    observedAt: status?.receivedAt ?? telemetry?.receivedAt ?? null,
  };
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
        "Prepare a controllable pump/valve command for explicit user confirmation. This tool NEVER executes MQTT commands. Use it first when a user asks to turn a pump/valve ON or OFF. It validates access, checks the device is controllable, reads current cached status, and returns a short-lived confirmationId. After calling it, clearly ask the user to confirm the exact action; do not execute until they explicitly confirm.",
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
        const cached = await readLatestDeviceMessage(device.farmId, device.id);
        const currentState = summarizeCurrentState(
          device,
          cached.status,
          cached.telemetry,
        );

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
          summary: `Prepared ${commandLabel(state, device.type)} for ${device.name}`,
          input: { deviceId, state },
          context: {
            deviceName: device.name,
            deviceType: device.type,
            farmName: device.farm.name,
            currentState,
            cacheDegraded: cached.cacheDegraded,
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
          currentState,
          cacheDegraded: cached.cacheDegraded,
          safety: {
            executed: false,
            requiresExplicitUserConfirmation: true,
            replayable: false,
            instruction:
              "Ask the user to explicitly confirm this exact action. Only call confirmAndExecuteDeviceCommand after the user clearly confirms, and pass this confirmationId, deviceId, and state unchanged.",
          },
        };
      },
    }),

    confirmAndExecuteDeviceCommand: tool({
      description:
        "Execute a previously prepared device command ONLY after the user has explicitly confirmed. Requires the confirmationId, deviceId, and state from prepareDeviceCommand. This tool verifies the confirmation token belongs to the current user, has not expired, was not created in the same request, re-checks ownership and device type, sends the MQTT command, and consumes the token so it cannot be replayed.",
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
          return {
            ok: false,
            code: "CONFIRMATION_INVALID",
            error:
              "Confirmation is missing, expired, already used, or could not be validated. Prepare the command again and ask the user to confirm.",
          };
        }

        if (confirmation.userId !== user.id) {
          return {
            ok: false,
            code: "CONFIRMATION_FORBIDDEN",
            error:
              "Confirmation does not belong to the current user. Prepare the command again.",
          };
        }

        if (
          confirmation.deviceId !== deviceId ||
          confirmation.state !== state
        ) {
          return {
            ok: false,
            code: "CONFIRMATION_MISMATCH",
            error:
              "Confirmation details do not match the requested device or state. Prepare the command again.",
          };
        }

        if (confirmation.createdInRequestId === requestId) {
          return {
            ok: false,
            code: "SAME_REQUEST",
            error:
              "A command cannot be prepared and executed in the same request. Ask the user for explicit confirmation and execute only in a later request.",
          };
        }

        const found = await findControllableDevice(user, confirmation.deviceId);

        if (!found.ok) {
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
          return {
            ok: false,
            code: "DEVICE_CHANGED",
            error:
              "The device no longer matches the prepared confirmation. Prepare the command again.",
            confirmationConsumed: true,
          };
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
          message: `Command sent: ${commandLabel(confirmation.state, device.type)} ${device.name}.`,
        };
      },
    }),
  };
}

export type DeviceControlTools = ReturnType<typeof createDeviceControlTools>;
