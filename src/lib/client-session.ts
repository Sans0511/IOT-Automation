/**
 * Browser-safe session helpers.
 *
 * Access tokens live for 15 minutes. A normal page navigation refreshes the
 * session through `/api/auth/refresh`, but long-lived panels (Farm Copilot,
 * live dashboards) can outlive the token. These helpers retry a request once
 * after refreshing instead of showing "session expired" while the 7-day
 * refresh cookie is still valid.
 */

import { fetchWithTimeout } from "./client-request";

let refreshPromise: Promise<boolean> | null = null;

function refreshSession(): Promise<boolean> {
  // Collapse concurrent 401s into one refresh so token rotation cannot race.
  if (!refreshPromise) {
    refreshPromise = fetch("/api/auth/refresh", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
    })
      .then((response) => response.ok)
      .catch(() => false)
      .finally(() => {
        refreshPromise = null;
      });
  }

  return refreshPromise;
}

/**
 * `fetch` that refreshes the session once and retries on a `401` response.
 *
 * The retry is only useful for replayable requests. Callers should pass a
 * string or `FormData` body, not a consumed stream. When `timeoutMs` is set,
 * each attempt gets its own bounded wait for response headers.
 */
export async function fetchWithSessionRetry(
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs?: number,
): Promise<Response> {
  const request = () =>
    timeoutMs === undefined
      ? fetch(input, { ...init, credentials: "same-origin" })
      : fetchWithTimeout(input, init, timeoutMs);

  const response = await request();

  if (response.status !== 401) {
    return response;
  }

  const refreshed = await refreshSession();

  if (!refreshed) {
    return response;
  }

  return request();
}
