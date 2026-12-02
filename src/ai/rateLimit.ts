import { logWarn } from "@/lib/logger";
import { getRedis } from "@/lib/redis";
import { errorMessage, withTimeout } from "./utils";

const DEFAULT_DAILY_LIMIT = 50;
const MAX_DAILY_LIMIT = 10_000;
const REDIS_TIMEOUT_MS = 2_000;
const KEY_PREFIX = "ai:daily";

export interface AiQuotaResult {
  allowed: boolean;
  limit: number;
  used: number;
  remaining: number;
  /** ISO-8601 UTC instant when the counter resets. */
  resetAt: string;
  /** Seconds until reset, suitable for `Retry-After`. */
  retryAfterSeconds: number;
  /** True when Redis was unavailable and the guard failed open. */
  degraded: boolean;
}

/** Reads `AI_DAILY_LIMIT`, clamped to a safe range. */
export function getDailyAiLimit(): number {
  const raw = process.env.AI_DAILY_LIMIT?.trim();

  if (!raw) {
    return DEFAULT_DAILY_LIMIT;
  }

  const value = Number(raw);

  if (!Number.isInteger(value) || value <= 0) {
    return DEFAULT_DAILY_LIMIT;
  }

  return Math.min(MAX_DAILY_LIMIT, value);
}

/** UTC midnight after `now`, so limits reset predictably across time zones. */
export function getDailyReset(now = new Date()): Date {
  return new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + 1,
      0,
      0,
      0,
      0,
    ),
  );
}

function buildQuotaResult(
  limit: number,
  used: number,
  resetAt: Date,
  degraded: boolean,
): AiQuotaResult {
  const retryAfterSeconds = Math.max(
    1,
    Math.ceil((resetAt.getTime() - Date.now()) / 1000),
  );

  return {
    allowed: used <= limit,
    limit,
    used,
    remaining: Math.max(0, limit - used),
    resetAt: resetAt.toISOString(),
    retryAfterSeconds,
    degraded,
  };
}

/**
 * Consumes one unit of the caller's daily AI quota.
 *
 * Uses `INCR` plus an expiry at UTC midnight. If Redis is missing or
 * unreachable the guard fails open (with a warning) so the chat route keeps
 * working in local/demo environments instead of crashing.
 */
export async function consumeDailyAiQuota(
  userId: string,
  limit = getDailyAiLimit(),
): Promise<AiQuotaResult> {
  const now = new Date();
  const resetAt = getDailyReset(now);
  const day = now.toISOString().slice(0, 10);
  const key = `${KEY_PREFIX}:${userId}:${day}`;
  const ttlSeconds = Math.max(
    60,
    Math.ceil((resetAt.getTime() - now.getTime()) / 1000),
  );

  try {
    const used = await withTimeout(
      (async () => {
        const redis = await getRedis();
        const count = await redis.incr(key);

        if (count === 1) {
          await redis.expire(key, ttlSeconds);
        } else {
          // Repair keys whose TTL was lost (e.g. a failed EXPIRE).
          const ttl = await redis.ttl(key);

          if (ttl < 0) {
            await redis.expire(key, ttlSeconds);
          }
        }

        return count;
      })(),
      REDIS_TIMEOUT_MS,
      "AI daily quota",
    );

    return buildQuotaResult(limit, used, resetAt, false);
  } catch (error) {
    logWarn("ai_daily_limit_unavailable", {
      error: errorMessage(error),
      userId,
      limit,
      fallback: "allow",
    });

    return buildQuotaResult(limit, 0, resetAt, true);
  }
}

/** HTTP headers describing the current quota state. */
export function quotaResponseHeaders(
  quota: AiQuotaResult,
): Record<string, string> {
  return {
    "X-AI-RateLimit-Limit": String(quota.limit),
    "X-AI-RateLimit-Remaining": String(quota.remaining),
    "X-AI-RateLimit-Reset": quota.resetAt,
    "X-AI-RateLimit-Degraded": String(quota.degraded),
  };
}
