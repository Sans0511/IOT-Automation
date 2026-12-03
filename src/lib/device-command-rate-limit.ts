/**
 * Lightweight per-user rate limit for device commands.
 *
 * Device commands publish to MQTT, so a retry storm or a stuck client could
 * spam the broker. The guard is intentionally small and fails open: if Redis is
 * unavailable the command still runs, mirroring the AI quota behaviour.
 */

import { logWarn } from "./logger";
import { getRedis } from "./redis";

/** Commands allowed per user inside one window. */
export const DEFAULT_DEVICE_COMMAND_LIMIT = 20;

/** Hard ceiling so a typo cannot disable the guard entirely. */
export const MAX_DEVICE_COMMAND_LIMIT = 500;

/** Fixed window for command counting. */
export const DEVICE_COMMAND_WINDOW_SECONDS = 60;

const REDIS_TIMEOUT_MS = 2_000;
const KEY_PREFIX = "device:command:rate";

export interface DeviceCommandQuota {
  allowed: boolean;
  limit: number;
  used: number;
  remaining: number;
  /** Seconds until the current window ends, suitable for `Retry-After`. */
  retryAfterSeconds: number;
  /** True when Redis was unavailable and the guard failed open. */
  degraded: boolean;
}

/** Reads `DEVICE_COMMAND_RATE_LIMIT` (commands per minute), clamped. */
export function getDeviceCommandLimit(): number {
  const raw = process.env.DEVICE_COMMAND_RATE_LIMIT?.trim();

  if (!raw) {
    return DEFAULT_DEVICE_COMMAND_LIMIT;
  }

  const value = Number(raw);

  if (!Number.isInteger(value) || value <= 0) {
    return DEFAULT_DEVICE_COMMAND_LIMIT;
  }

  return Math.min(MAX_DEVICE_COMMAND_LIMIT, value);
}

/** Pure result builder, exported so the boundary rules are unit tested. */
export function buildDeviceCommandQuota(
  limit: number,
  used: number,
  retryAfterSeconds: number,
  degraded = false,
): DeviceCommandQuota {
  return {
    allowed: used <= limit,
    limit,
    used,
    remaining: Math.max(0, limit - used),
    retryAfterSeconds: Math.max(1, Math.ceil(retryAfterSeconds)),
    degraded,
  };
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
 * Counts one device command for `userId`.
 *
 * The counter key also stores its window TTL, so a lost `EXPIRE` is repaired on
 * the next call instead of leaving a permanent block.
 */
export async function consumeDeviceCommandQuota(
  userId: string,
  limit = getDeviceCommandLimit(),
): Promise<DeviceCommandQuota> {
  const key = `${KEY_PREFIX}:${userId}`;

  try {
    const result = await withTimeout(
      (async () => {
        const redis = await getRedis();
        const used = await redis.incr(key);

        if (used === 1) {
          await redis.expire(key, DEVICE_COMMAND_WINDOW_SECONDS);
          return { used, ttl: DEVICE_COMMAND_WINDOW_SECONDS };
        }

        let ttl = await redis.ttl(key);

        if (ttl < 0) {
          await redis.expire(key, DEVICE_COMMAND_WINDOW_SECONDS);
          ttl = DEVICE_COMMAND_WINDOW_SECONDS;
        }

        return { used, ttl };
      })(),
      REDIS_TIMEOUT_MS,
      "Device command rate limit",
    );

    return buildDeviceCommandQuota(limit, result.used, result.ttl);
  } catch (error) {
    logWarn("device_command_rate_limit_unavailable", {
      error: error instanceof Error ? error.message : String(error),
      userId,
      limit,
      fallback: "allow",
    });

    return buildDeviceCommandQuota(
      limit,
      0,
      DEVICE_COMMAND_WINDOW_SECONDS,
      true,
    );
  }
}

/** HTTP headers describing the current command quota. */
export function deviceCommandQuotaHeaders(
  quota: DeviceCommandQuota,
): Record<string, string> {
  return {
    "X-Command-RateLimit-Limit": String(quota.limit),
    "X-Command-RateLimit-Remaining": String(quota.remaining),
    "X-Command-RateLimit-Degraded": String(quota.degraded),
  };
}
