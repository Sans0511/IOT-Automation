import { randomUUID } from "node:crypto";
import { getRedis } from "@/lib/redis";
import { logWarn } from "@/lib/logger";
import { errorMessage, withTimeout } from "./utils";
import type { DeviceCommand } from "@/lib/device-control";

const KEY_PREFIX = "ai:cmd-confirm";
const DEFAULT_TTL_SECONDS = 180;
const MIN_TTL_SECONDS = 120;
const MAX_TTL_SECONDS = 300;
const REDIS_TIMEOUT_MS = 2_000;

/**
 * A short-lived, single-use record authorising one device command.
 *
 * `createdInRequestId` ties the confirmation to the chat request that created
 * it, so the same model turn cannot prepare and execute in one go.
 */
export interface DeviceCommandConfirmation {
  id: string;
  userId: string;
  farmId: string;
  deviceId: string;
  state: DeviceCommand;
  createdInRequestId: string;
  createdAt: string;
  expiresAt: string;
}

export interface CreatedDeviceCommandConfirmation
  extends DeviceCommandConfirmation {
  ttlSeconds: number;
}

/** Reads `AI_COMMAND_CONFIRMATION_TTL_SECONDS`, clamped to 2-5 minutes. */
export function getConfirmationTtlSeconds(): number {
  const raw = process.env.AI_COMMAND_CONFIRMATION_TTL_SECONDS?.trim();

  if (!raw) {
    return DEFAULT_TTL_SECONDS;
  }

  const value = Number(raw);

  if (!Number.isInteger(value)) {
    return DEFAULT_TTL_SECONDS;
  }

  return Math.min(MAX_TTL_SECONDS, Math.max(MIN_TTL_SECONDS, value));
}

function confirmationKey(id: string): string {
  return `${KEY_PREFIX}:${id}`;
}

function isDeviceCommand(value: unknown): value is DeviceCommand {
  return value === "ON" || value === "OFF";
}

function isConfirmation(value: unknown): value is DeviceCommandConfirmation {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const record = value as Record<string, unknown>;

  return (
    typeof record.id === "string" &&
    typeof record.userId === "string" &&
    typeof record.farmId === "string" &&
    typeof record.deviceId === "string" &&
    isDeviceCommand(record.state) &&
    typeof record.createdInRequestId === "string" &&
    typeof record.createdAt === "string" &&
    typeof record.expiresAt === "string"
  );
}

/**
 * Stores a confirmation request in Redis with a short TTL.
 *
 * Throws when Redis is unavailable; callers must fail closed because a
 * confirmation cannot be issued without the store.
 */
export async function createDeviceCommandConfirmation(input: {
  userId: string;
  farmId: string;
  deviceId: string;
  state: DeviceCommand;
  createdInRequestId: string;
}): Promise<CreatedDeviceCommandConfirmation> {
  const ttlSeconds = getConfirmationTtlSeconds();
  const now = new Date();
  const record: CreatedDeviceCommandConfirmation = {
    id: `cmd_${randomUUID()}`,
    userId: input.userId,
    farmId: input.farmId,
    deviceId: input.deviceId,
    state: input.state,
    createdInRequestId: input.createdInRequestId,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + ttlSeconds * 1000).toISOString(),
    ttlSeconds,
  };

  await withTimeout(
    (async () => {
      const redis = await getRedis();
      const stored = await redis.set(
        confirmationKey(record.id),
        JSON.stringify(record),
        { EX: ttlSeconds, NX: true },
      );

      if (stored === null) {
        throw new Error("Could not allocate a unique confirmation id");
      }
    })(),
    REDIS_TIMEOUT_MS,
    "Create device command confirmation",
  );

  return record;
}

/**
 * Atomically reads and deletes a confirmation record.
 *
 * `GETDEL` guarantees a token can only be consumed once, even if two requests
 * race. Returns `null` when the record is missing, expired, or malformed.
 */
export async function consumeDeviceCommandConfirmation(
  confirmationId: string,
): Promise<DeviceCommandConfirmation | null> {
  try {
    const raw = await withTimeout(
      (async () => {
        const redis = await getRedis();
        return redis.getDel(confirmationKey(confirmationId));
      })(),
      REDIS_TIMEOUT_MS,
      "Consume device command confirmation",
    );

    if (!raw) {
      return null;
    }

    const parsed: unknown = JSON.parse(raw);
    return isConfirmation(parsed) ? parsed : null;
  } catch (error) {
    // Redis failures must never fall through to execution.
    logWarn("ai_command_confirmation_unavailable", {
      error: errorMessage(error),
    });
    return null;
  }
}
