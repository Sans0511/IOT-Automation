import type { DeviceType } from "@prisma/client";
import { logWarn } from "./logger";
import { prisma } from "./prisma";
import { getRedis } from "./redis";
import {
  deviceMessageKey,
  parseDeviceMessageEnvelope,
  type DeviceMessageEnvelope,
} from "./telemetry";
import type { RainDeviceInput } from "./device-safety";

const REDIS_TIMEOUT_MS = 2_000;
const RAIN_DEVICE_TYPES = new Set<DeviceType>(["RAIN_DETECTION"]);

export interface DeviceSafetyCache {
  status: DeviceMessageEnvelope | null;
  telemetry: DeviceMessageEnvelope | null;
  rainDevices: RainDeviceInput[];
  cacheDegraded: boolean;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string) {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${ms}ms`));
    }, ms);

    timer.unref?.();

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
 * Loads the live safety inputs for one controllable device: its cached status
 * and telemetry plus every rain sensor on the same farm. Redis failures degrade
 * to empty data so callers can treat the state as unknown instead of failing
 * the whole command.
 */
export async function loadDeviceSafetyCache(
  farmId: string,
  deviceId: string,
): Promise<DeviceSafetyCache> {
  const devices = await prisma.device.findMany({
    where: {
      farmId,
      OR: [{ id: deviceId }, { type: { in: [...RAIN_DEVICE_TYPES] } }],
    },
    select: { id: true, name: true, type: true },
    orderBy: { createdAt: "asc" },
  });

  if (devices.length === 0) {
    return {
      status: null,
      telemetry: null,
      rainDevices: [],
      cacheDegraded: false,
    };
  }

  const keys = devices.flatMap((device) => [
    deviceMessageKey(farmId, device.id, "status"),
    deviceMessageKey(farmId, device.id, "telemetry"),
  ]);

  try {
    const values = await withTimeout(
      (async () => {
        const redis = await getRedis();
        return redis.mGet(keys);
      })(),
      REDIS_TIMEOUT_MS,
      "Device safety cache read",
    );

    const envelopes = devices.map((device, index) => {
      const statusValue = values[index * 2];
      const telemetryValue = values[index * 2 + 1];

      return {
        status: statusValue
          ? parseDeviceMessageEnvelope(statusValue)
          : null,
        telemetry: telemetryValue
          ? parseDeviceMessageEnvelope(telemetryValue)
          : null,
      };
    });

    const targetIndex = devices.findIndex((device) => device.id === deviceId);
    const target = targetIndex >= 0 ? envelopes[targetIndex] : null;

    return {
      status: target?.status ?? null,
      telemetry: target?.telemetry ?? null,
      rainDevices: devices
        .map((device, index) => ({ device, ...envelopes[index] }))
        .filter((entry) => RAIN_DEVICE_TYPES.has(entry.device.type))
        .map((entry) => ({
          id: entry.device.id,
          name: entry.device.name,
          type: entry.device.type,
          status: entry.status,
          telemetry: entry.telemetry,
        })),
      cacheDegraded: false,
    };
  } catch (error) {
    logWarn("device_safety_cache_unavailable", {
      farmId,
      deviceId,
      error: error instanceof Error ? error.message : String(error),
    });

    return {
      status: null,
      telemetry: null,
      rainDevices: devices
        .filter((device) => RAIN_DEVICE_TYPES.has(device.type))
        .map((device) => ({
          id: device.id,
          name: device.name,
          type: device.type,
          status: null,
          telemetry: null,
        })),
      cacheDegraded: true,
    };
  }
}
