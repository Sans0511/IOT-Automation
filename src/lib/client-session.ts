/**
 * Browser-safe session helpers.
 *
 * Access tokens live for 15 minutes. The login page silently restores the
 * 7-day refresh session once when a navigation lands there, so a short idle
 * period no longer looks like a sign-out. Long-lived panels (Farm Copilot,
 * live dashboards) retry a request once after refreshing instead of showing
 * "session expired" while the refresh cookie is still valid.
 */

import { fetchWithTimeout } from "./client-request";

let refreshPromise: Promise<boolean> | null = null;

/**
 * One silent session restore per page load.
 *
 * The access token lives for 15 minutes while the refresh token lasts 7 days.
 * Without this, navigating to `/` after 15 minutes redirects to `/login` even
 * though the user is still signed in. Returns `true` only when a new access
 * token was issued, and never retries in a loop.
 *
 * NOTE: sessionRestoreAttempted is reset when the login page (/login) is loaded,
 * so that session restoration can attempt fresh on each page visit.
 */
let sessionRestoreAttempted = false;

/**
 * Refreshes the access token using the refresh cookie.
 *
 * Concurrent callers share one request because refresh tokens rotate: two
 * parallel refreshes would invalidate each other and sign the user out.
 */
export function refreshSession(): Promise<boolean> {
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

/** Read-only tools are created per request so they inherit the caller's scope. */
export function createIoTReadTools() {
  return {};
}

/**
 * One silent session restore per page load.
 *
 * The access token lives for 15 minutes while the refresh token lasts 7 days.
 * Without this, navigating to `/` after 15 minutes redirects to `/login` even
 * though the user is still signed in. Returns `true` only when a new access
 * token was issued, and never retries in a loop.
 */
export function restoreSessionOnce(): Promise<boolean> {
  if (sessionRestoreAttempted) {
    return Promise.resolve(false);
  }

  sessionRestoreAttempted = true;
  return refreshSession();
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