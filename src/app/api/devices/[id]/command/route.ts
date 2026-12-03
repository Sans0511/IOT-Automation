import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { canAccessOwner, getAuthenticatedUser } from "@/lib/api-auth";
import { recordAuditLog } from "@/lib/audit-log";
import { isControllableDeviceType } from "@/lib/device-control";
import {
  buildSafetyAuditContext,
  evaluateDeviceSafety,
  firstSafetyMessage,
  type DeviceSafetyResult,
} from "@/lib/device-safety";
import { loadDeviceSafetyCache } from "@/lib/device-safety-cache";
import {
  badRequestResponse,
  isObjectId,
  notFoundResponse,
  readJsonBody,
  readTrimmedString,
  serverErrorResponse,
  unauthorizedResponse,
} from "@/lib/api-helpers";
import { persistDeviceStatusHistory } from "@/lib/device-history";
import {
  consumeDeviceCommandQuota,
  deviceCommandQuotaHeaders,
} from "@/lib/device-command-rate-limit";
import { COMMAND_STATUS_FRESH_MS, millisecondsToSeconds } from "@/lib/freshness";
import { logError, logWarn } from "@/lib/logger";
import { sendDeviceCommand } from "@/lib/mqttClient";
import { prisma } from "@/lib/prisma";
import { cacheDeviceStatus, publishDeviceStatus } from "@/lib/redis";

interface RouteParams {
  params: Promise<{ id: string }>;
}

const COMMANDS = new Set(["ON", "OFF"]);

export async function POST(request: NextRequest, { params }: RouteParams) {
  const user = getAuthenticatedUser(request);

  if (!user) {
    return unauthorizedResponse();
  }

  const { id } = await params;

  if (!isObjectId(id)) {
    return badRequestResponse("Invalid device id");
  }

  const quota = await consumeDeviceCommandQuota(user.id);
  const quotaHeaders = deviceCommandQuotaHeaders(quota);

  if (!quota.allowed) {
    return NextResponse.json(
      {
        error: `Too many device commands. Try again in ${quota.retryAfterSeconds} seconds.`,
        code: "RATE_LIMITED",
      },
      {
        status: 429,
        headers: {
          ...quotaHeaders,
          "Retry-After": String(quota.retryAfterSeconds),
        },
      },
    );
  }

  const body = await readJsonBody(request);

  if (!body) {
    return badRequestResponse("A valid JSON body is required");
  }

  const rawCommand = readTrimmedString(body, "command");

  if (!rawCommand || !COMMANDS.has(rawCommand.toUpperCase())) {
    return badRequestResponse("Command must be ON or OFF");
  }

  const command = rawCommand.toUpperCase() as "ON" | "OFF";
  const requestId = randomUUID();
  const startedAt = Date.now();
  const auditActor = {
    actorType: "USER" as const,
    userId: user.id,
    userEmail: user.email,
    userRole: user.role,
    sessionId: null,
    requestId,
  };
  let deviceAudit: {
    id: string;
    name: string;
    type: string;
    farmId: string;
  } | null = null;
  let mqttPublished = false;
  let safety: DeviceSafetyResult | null = null;

  try {
    const device = await prisma.device.findUnique({
      where: { id },
      include: {
        farm: {
          select: { id: true, ownerId: true },
        },
      },
    });

    if (!device || !canAccessOwner(user, device.farm.ownerId)) {
      await recordAuditLog({
        ...auditActor,
        source: "HTTP_DEVICE_COMMAND",
        action: "device.command",
        farmId: device?.farm.id ?? null,
        deviceId: device?.id ?? id,
        outcome: "failure",
        summary: "Device command rejected because the device was not found or is not accessible",
        input: { command },
        errorCode: device ? "FORBIDDEN" : "NOT_FOUND",
        durationMs: Date.now() - startedAt,
      });

      return notFoundResponse("Device not found");
    }

    deviceAudit = {
      id: device.id,
      name: device.name,
      type: device.type,
      farmId: device.farm.id,
    };

    if (!isControllableDeviceType(device.type)) {
      await recordAuditLog({
        ...auditActor,
        source: "HTTP_DEVICE_COMMAND",
        action: "device.command",
        farmId: device.farm.id,
        deviceId: device.id,
        outcome: "failure",
        summary: `Device command rejected for non-controllable device ${device.name}`,
        input: { command },
        context: { deviceName: device.name, deviceType: device.type },
        errorCode: "NOT_CONTROLLABLE",
        durationMs: Date.now() - startedAt,
      });

      return badRequestResponse("This device cannot be switched on or off");
    }

    const cached = await loadDeviceSafetyCache(device.farm.id, device.id);
    safety = evaluateDeviceSafety({
      device,
      command,
      status: cached.status,
      telemetry: cached.telemetry,
      rainDevices: cached.rainDevices,
    });

    if (!safety.allowed) {
      const reason = firstSafetyMessage(safety);

      await recordAuditLog({
        ...auditActor,
        source: "HTTP_DEVICE_COMMAND",
        action: "device.command",
        farmId: device.farm.id,
        deviceId: device.id,
        outcome: "failure",
        summary: `Blocked ${command} for ${device.name}: ${reason ?? "safety check failed"}`,
        input: { command },
        context: {
          deviceName: device.name,
          deviceType: device.type,
          cacheDegraded: cached.cacheDegraded,
          safety: buildSafetyAuditContext(safety),
        },
        errorCode: "SAFETY_BLOCKED",
        errorMessage: reason,
        durationMs: Date.now() - startedAt,
      });

      return NextResponse.json(
        {
          error:
            reason ??
            "This command is blocked by the device safety checks. Nothing was executed.",
          code: "SAFETY_BLOCKED",
          safety,
        },
        { status: 409 },
      );
    }

    try {
      await sendDeviceCommand(device.farm.id, device.id, { state: command });
      mqttPublished = true;
    } catch (error) {
      await recordAuditLog({
        ...auditActor,
        source: "HTTP_DEVICE_COMMAND",
        action: "device.command",
        farmId: device.farm.id,
        deviceId: device.id,
        outcome: "error",
        summary: `MQTT publish failed for ${device.name}`,
        input: { command },
        context: {
          deviceName: device.name,
          deviceType: device.type,
          mqttPublished: false,
          safety: safety ? buildSafetyAuditContext(safety) : null,
        },
        errorCode: "MQTT_PUBLISH_FAILED",
        errorMessage: error instanceof Error ? error.message : String(error),
        durationMs: Date.now() - startedAt,
      });

      logError("device_command_mqtt_unavailable", {
        deviceId: device.id,
        error: error instanceof Error ? error.message : String(error),
      });

      return NextResponse.json(
        {
          error:
            "MQTT is not available right now. The command was not sent; try again shortly.",
          code: "MQTT_UNAVAILABLE",
        },
        { status: 503, headers: quotaHeaders },
      );
    }

    const isValve = device.type === "SOLENOID_VALVE" || device.type === "VALVE";
    const statusEnvelope = {
      farmId: device.farm.id,
      deviceId: device.id,
      kind: "status" as const,
      payload: {
        state: "ONLINE",
        source: "command",
        [isValve ? "valveOpen" : "pumpOn"]: command === "ON",
      },
      topic: `farm/${device.farm.id}/device/${device.id}/status`,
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
      logWarn("device_command_history_persist_failed", {
        deviceId: device.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    await recordAuditLog({
      ...auditActor,
      source: "HTTP_DEVICE_COMMAND",
      action: "device.command",
      farmId: device.farm.id,
      deviceId: device.id,
      outcome: "success",
      summary: `Sent ${command} to ${device.name}`,
      input: { command },
      context: {
        deviceName: device.name,
        deviceType: device.type,
        mqttPublished,
        statusCached: true,
        safety: safety ? buildSafetyAuditContext(safety) : null,
      },
      durationMs: Date.now() - startedAt,
    });

    return NextResponse.json(
      {
        deviceId: device.id,
        command,
        safety,
      },
      { headers: quotaHeaders },
    );
  } catch (error) {
    await recordAuditLog({
      ...auditActor,
      source: "HTTP_DEVICE_COMMAND",
      action: "device.command",
      farmId: deviceAudit?.farmId ?? null,
      deviceId: deviceAudit?.id ?? id,
      outcome: "error",
      summary: deviceAudit
        ? `Device command failed after MQTT publish for ${deviceAudit.name}`
        : "Device command failed before dispatch",
      input: { command },
      context: {
        deviceName: deviceAudit?.name ?? null,
        deviceType: deviceAudit?.type ?? null,
        mqttPublished,
        safety: safety ? buildSafetyAuditContext(safety) : null,
      },
      errorCode: mqttPublished ? "POST_COMMAND_FAILED" : "COMMAND_FAILED",
      errorMessage: error instanceof Error ? error.message : String(error),
      durationMs: Date.now() - startedAt,
    });

    return serverErrorResponse("Send device command", error);
  }
}
