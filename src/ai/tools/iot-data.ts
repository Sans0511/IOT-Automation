import type { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/lib/api-auth";
import { logWarn } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { getRedis } from "@/lib/redis";
import {
  deviceMessageKey,
  getMoisturePercent,
  parseDeviceMessageEnvelope,
  resolveDeviceRuntimeStatus,
  type DeviceMessageEnvelope,
  type DeviceRuntimeStatus,
} from "@/lib/telemetry";
import { errorMessage, withTimeout } from "../utils";

const REDIS_TIMEOUT_MS = 2_000;
const DEFAULT_MOISTURE_THRESHOLD = 30;

export interface IotMessageSummary {
  receivedAt: string;
  payload: Record<string, unknown>;
}

export interface IotDeviceSnapshot {
  id: string;
  name: string;
  type: string;
  farmId: string;
  farmName: string;
  farmLocation: string;
  runtime: DeviceRuntimeStatus;
  latestStatus: IotMessageSummary | null;
  latestTelemetry: IotMessageSummary | null;
  moisturePercent: number | null;
}

export interface IotFarmOverview {
  id: string;
  name: string;
  location: string;
  devices: IotDeviceSnapshot[];
}

export interface IotDevicesOverview {
  generatedAt: string;
  farmCount: number;
  deviceCount: number;
  farms: IotFarmOverview[];
}

export interface IotLatestTelemetry {
  generatedAt: string;
  devices: Array<
    Pick<
      IotDeviceSnapshot,
      | "id"
      | "name"
      | "type"
      | "farmId"
      | "farmName"
      | "runtime"
      | "latestStatus"
      | "latestTelemetry"
      | "moisturePercent"
    >
  >;
  note: string;
}

export type IotAlertSeverity = "critical" | "warning" | "info";

export interface IotAlert {
  id: string;
  severity: IotAlertSeverity;
  type: "offline" | "stale" | "no-data" | "rain" | "low-moisture";
  message: string;
  farmId: string;
  farmName: string;
  deviceId: string;
  deviceName: string;
  observedAt: string | null;
}

export interface IotRecentAlerts {
  generatedAt: string;
  moistureThreshold: number;
  alerts: IotAlert[];
  note: string;
}

export type DeviceWithFarm = Prisma.DeviceGetPayload<{
  include: { farm: { select: { id: true; name: true; location: true } } };
}>;

interface DeviceFilter {
  farmId?: string;
  deviceId?: string;
}

const SEVERITY_ORDER: Record<IotAlertSeverity, number> = {
  critical: 0,
  warning: 1,
  info: 2,
};

/**
 * Loads the devices the authenticated user can see.
 *
 * Reuses the same ownership rule as the HTTP APIs: admins see every farm,
 * users only see farms they own.
 */
export async function findAccessibleDevices(
  user: AuthenticatedUser,
  { farmId, deviceId }: DeviceFilter,
): Promise<DeviceWithFarm[]> {
  return prisma.device.findMany({
    where: {
      ...(farmId ? { farmId } : {}),
      ...(deviceId ? { id: deviceId } : {}),
      ...(user.role === "ADMIN" ? {} : { farm: { ownerId: user.id } }),
    },
    include: {
      farm: { select: { id: true, name: true, location: true } },
    },
    orderBy: [{ farmId: "asc" }, { createdAt: "asc" }],
  });
}

/**
 * Reads the latest status and telemetry snapshots from Redis.
 *
 * These are single-value live caches written by `server/mqttWorker.ts`.
 * Historical records live in MongoDB and are read by the history tool. Redis
 * failures degrade to "no data" rather than failing the whole tool call.
 */
async function readCachedMessages(devices: DeviceWithFarm[]): Promise<{
  status: Map<string, DeviceMessageEnvelope>;
  telemetry: Map<string, DeviceMessageEnvelope>;
  degraded: boolean;
}> {
  const status = new Map<string, DeviceMessageEnvelope>();
  const telemetry = new Map<string, DeviceMessageEnvelope>();

  if (devices.length === 0) {
    return { status, telemetry, degraded: false };
  }

  const keys: string[] = [];

  for (const device of devices) {
    keys.push(deviceMessageKey(device.farmId, device.id, "status"));
    keys.push(deviceMessageKey(device.farmId, device.id, "telemetry"));
  }

  try {
    const values = await withTimeout(
      (async () => {
        const redis = await getRedis();
        return redis.mGet(keys);
      })(),
      REDIS_TIMEOUT_MS,
      "AI IoT cache read",
    );

    devices.forEach((device, index) => {
      const statusValue = values[index * 2];
      const telemetryValue = values[index * 2 + 1];
      const statusEnvelope = statusValue
        ? parseDeviceMessageEnvelope(statusValue)
        : null;
      const telemetryEnvelope = telemetryValue
        ? parseDeviceMessageEnvelope(telemetryValue)
        : null;

      if (statusEnvelope) {
        status.set(device.id, statusEnvelope);
      }

      if (telemetryEnvelope) {
        telemetry.set(device.id, telemetryEnvelope);
      }
    });

    return { status, telemetry, degraded: false };
  } catch (error) {
    logWarn("ai_iot_cache_unavailable", {
      error: errorMessage(error),
      deviceCount: devices.length,
    });

    return { status, telemetry, degraded: true };
  }
}

function toSummary(
  envelope: DeviceMessageEnvelope | undefined,
): IotMessageSummary | null {
  if (!envelope) {
    return null;
  }

  return {
    receivedAt: envelope.receivedAt,
    payload: envelope.payload,
  };
}

export async function loadSnapshots(
  user: AuthenticatedUser,
  filter: DeviceFilter,
): Promise<{ snapshots: IotDeviceSnapshot[]; degraded: boolean }> {
  const devices = await findAccessibleDevices(user, filter);
  const messages = await readCachedMessages(devices);

  const snapshots = devices.map((device): IotDeviceSnapshot => {
    const status = messages.status.get(device.id);
    const telemetry = messages.telemetry.get(device.id);

    return {
      id: device.id,
      name: device.name,
      type: device.type,
      farmId: device.farmId,
      farmName: device.farm.name,
      farmLocation: device.farm.location,
      runtime: resolveDeviceRuntimeStatus(device.type, status, telemetry),
      latestStatus: toSummary(status),
      latestTelemetry: toSummary(telemetry),
      moisturePercent: getMoisturePercent(telemetry),
    };
  });

  return { snapshots, degraded: messages.degraded };
}

/** Returns farms and devices with their latest known runtime state. */
export async function getDevicesOverview(
  user: AuthenticatedUser,
  { farmId }: { farmId?: string } = {},
): Promise<IotDevicesOverview> {
  const { snapshots } = await loadSnapshots(user, { farmId });
  const farms = new Map<string, IotFarmOverview>();

  for (const snapshot of snapshots) {
    const existing = farms.get(snapshot.farmId);

    if (existing) {
      existing.devices.push(snapshot);
      continue;
    }

    farms.set(snapshot.farmId, {
      id: snapshot.farmId,
      name: snapshot.farmName,
      location: snapshot.farmLocation,
      devices: [snapshot],
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    farmCount: farms.size,
    deviceCount: snapshots.length,
    farms: [...farms.values()],
  };
}

/** Returns the latest cached status/telemetry plus optional moisture values. */
export async function getLatestTelemetry(
  user: AuthenticatedUser,
  { farmId, deviceId }: DeviceFilter = {},
): Promise<IotLatestTelemetry> {
  const { snapshots, degraded } = await loadSnapshots(user, {
    farmId,
    deviceId,
  });

  const note = degraded
    ? "Redis cache is unavailable right now, so live status/telemetry could not be read. No values were invented."
    : snapshots.length === 0
      ? "No accessible device matched this request."
      : "This is the latest cached snapshot per device. Use getHistoricalSummary for trends, rain events, or pump/valve runtime.";

  return {
    generatedAt: new Date().toISOString(),
    devices: snapshots.map((snapshot) => ({
      id: snapshot.id,
      name: snapshot.name,
      type: snapshot.type,
      farmId: snapshot.farmId,
      farmName: snapshot.farmName,
      runtime: snapshot.runtime,
      latestStatus: snapshot.latestStatus,
      latestTelemetry: snapshot.latestTelemetry,
      moisturePercent: snapshot.moisturePercent,
    })),
    note,
  };
}

function clampMoistureThreshold(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return DEFAULT_MOISTURE_THRESHOLD;
  }

  return Math.min(100, Math.max(0, Math.round(value)));
}

/**
 * Derives alerts from cached device snapshots.
 *
 * There is no alerts collection yet, so this is computed at request time from
 * the same runtime-state rules the dashboard uses.
 */
export async function getRecentAlerts(
  user: AuthenticatedUser,
  {
    farmId,
    moistureThreshold,
  }: { farmId?: string; moistureThreshold?: number } = {},
): Promise<IotRecentAlerts> {
  const { snapshots, degraded } = await loadSnapshots(user, { farmId });
  const threshold = clampMoistureThreshold(moistureThreshold);
  const alerts: IotAlert[] = [];

  for (const snapshot of snapshots) {
    const observedAt =
      snapshot.latestTelemetry?.receivedAt ??
      snapshot.latestStatus?.receivedAt ??
      null;
    const base = {
      farmId: snapshot.farmId,
      farmName: snapshot.farmName,
      deviceId: snapshot.id,
      deviceName: snapshot.name,
      observedAt,
    };

    if (snapshot.runtime.state === "OFFLINE") {
      alerts.push({
        id: `offline:${snapshot.id}`,
        severity: "warning",
        type: "offline",
        message: `${snapshot.name} on ${snapshot.farmName} is offline.`,
        ...base,
      });
    } else if (snapshot.runtime.state === "STALE") {
      alerts.push({
        id: `stale:${snapshot.id}`,
        severity: "warning",
        type: "stale",
        message: `${snapshot.name} on ${snapshot.farmName} has not reported recently.`,
        ...base,
      });
    } else if (snapshot.runtime.state === "NO DATA") {
      alerts.push({
        id: `no-data:${snapshot.id}`,
        severity: "info",
        type: "no-data",
        message: `${snapshot.name} on ${snapshot.farmName} has no cached reading yet.`,
        ...base,
      });
    }

    if (snapshot.runtime.state === "RAINING") {
      alerts.push({
        id: `rain:${snapshot.id}`,
        severity: "info",
        type: "rain",
        message: `${snapshot.name} on ${snapshot.farmName} reports rain.`,
        ...base,
      });
    }

    if (
      snapshot.moisturePercent !== null &&
      snapshot.moisturePercent < threshold
    ) {
      const critical = snapshot.moisturePercent <= Math.max(0, threshold - 15);

      alerts.push({
        id: `low-moisture:${snapshot.id}`,
        severity: critical ? "critical" : "warning",
        type: "low-moisture",
        message: `${snapshot.name} on ${snapshot.farmName} reads ${snapshot.moisturePercent}% soil moisture (threshold ${threshold}%).`,
        ...base,
      });
    }
  }

  alerts.sort(
    (left, right) =>
      SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity] ||
      left.deviceName.localeCompare(right.deviceName),
  );

  const note = degraded
    ? "Redis cache is unavailable right now, so alerts could not be evaluated from live snapshots."
    : "Alerts are derived at request time from cached device snapshots; no alert history is stored.";

  return {
    generatedAt: new Date().toISOString(),
    moistureThreshold: threshold,
    alerts,
    note,
  };
}
