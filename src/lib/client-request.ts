/**
 * Browser-safe request helpers.
 *
 * Everything here is dependency-free and side-effect free so it can be used
 * from client components and unit tested with Node's test runner.
 */

/** Default ceiling for a normal JSON request. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

/** Default ceiling for waiting for the first byte of an AI chat response. */
export const AI_HEADER_TIMEOUT_MS = 30_000;

/** First reconnect delay for the realtime stream. */
export const RECONNECT_BASE_DELAY_MS = 2_000;

/** Largest delay between realtime stream reconnect attempts. */
export const RECONNECT_MAX_DELAY_MS = 30_000;

/** Realtime stream reconnects before showing the offline state. */
export const MAX_RECONNECT_ATTEMPTS = 5;

export class RequestTimeoutError extends Error {
  readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super(`Request timed out after ${timeoutMs}ms`);
    this.name = "RequestTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

export interface RequestDeadline {
  /** Aborts when the timeout elapses or the external signal aborts. */
  signal: AbortSignal;
  /** Removes the timeout and external abort listener. Safe to call twice. */
  clear: () => void;
  /** True when the deadline aborted the request itself. */
  didTimeout: () => boolean;
}

/**
 * Creates an abort signal that fires after `timeoutMs` or when `externalSignal`
 * aborts, whichever happens first.
 */
export function createRequestDeadline(
  timeoutMs: number,
  externalSignal?: AbortSignal | null,
): RequestDeadline {
  const controller = new AbortController();
  let timedOut = false;
  let cleared = false;

  const abortFromExternal = () => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      abortFromExternal();
    } else {
      externalSignal.addEventListener("abort", abortFromExternal, {
        once: true,
      });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new RequestTimeoutError(timeoutMs));
  }, timeoutMs);

  return {
    signal: controller.signal,
    clear: () => {
      if (cleared) {
        return;
      }

      cleared = true;
      clearTimeout(timer);
      externalSignal?.removeEventListener("abort", abortFromExternal);
    },
    didTimeout: () => timedOut,
  };
}

/**
 * `fetch` with a bounded wait for response headers.
 *
 * The timeout covers connecting and receiving headers, not reading a streaming
 * body. Callers that need to stop a body stream must keep their own signal.
 */
export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
): Promise<Response> {
  const deadline = createRequestDeadline(timeoutMs, init.signal);

  try {
    return await fetch(input, { ...init, signal: deadline.signal });
  } catch (error) {
    if (deadline.didTimeout()) {
      throw new RequestTimeoutError(timeoutMs);
    }

    throw error;
  } finally {
    deadline.clear();
  }
}

/**
 * Exponential backoff with a hard cap.
 *
 * `attempt` is zero-based: 2s, 4s, 8s, 16s, 30s by default.
 */
export function computeReconnectDelay(
  attempt: number,
  baseMs = RECONNECT_BASE_DELAY_MS,
  maxMs = RECONNECT_MAX_DELAY_MS,
): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  return Math.min(maxMs, baseMs * 2 ** safeAttempt);
}

export function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  );
}
