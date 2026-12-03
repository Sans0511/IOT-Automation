import { NextResponse, type NextRequest } from "next/server";
import {
  ACCESS_AUDIENCE,
  ACCESS_TOKEN_MAX_AGE_SECONDS,
  type AccessTokenPayload,
  verifyToken,
} from "@/lib/jwt";

const ACCESS_TOKEN_COOKIE = "access_token";
const REFRESH_TOKEN_COOKIE = "refresh_token";

function isAuthenticated(request: NextRequest): boolean {
  const token = request.cookies.get(ACCESS_TOKEN_COOKIE)?.value ?? "";
  const payload = verifyToken<AccessTokenPayload>(
    token,
    process.env.JWT_ACCESS_SECRET,
    ACCESS_AUDIENCE,
    ACCESS_TOKEN_MAX_AGE_SECONDS,
  );

  return (
    payload?.type === "access" &&
    typeof payload.sub === "string" &&
    typeof payload.email === "string" &&
    (payload.role === "ADMIN" || payload.role === "USER")
  );
}

/** Applies rotated cookies to the response and to the forwarded request. */
function withRefreshedCookies(
  request: NextRequest,
  setCookies: string[],
  redirectTo?: string,
): NextResponse {
  const cookies = new Map<string, string>();

  for (const entry of (request.headers.get("cookie") ?? "").split(";")) {
    const separator = entry.indexOf("=");

    if (separator > 0) {
      cookies.set(
        entry.slice(0, separator).trim(),
        entry.slice(separator + 1).trim(),
      );
    }
  }

  for (const setCookie of setCookies) {
    const pair = setCookie.split(";", 1)[0];
    const separator = pair.indexOf("=");

    if (separator > 0) {
      cookies.set(
        pair.slice(0, separator).trim(),
        pair.slice(separator + 1).trim(),
      );
    }
  }

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(
    "cookie",
    [...cookies].map(([name, value]) => `${name}=${value}`).join("; "),
  );

  const response = redirectTo
    ? NextResponse.redirect(new URL(redirectTo, request.url))
    : NextResponse.next({ request: { headers: requestHeaders } });

  for (const setCookie of setCookies) {
    response.headers.append("set-cookie", setCookie);
  }

  return response;
}

/** Exchanges the refresh cookie for new tokens through the existing endpoint. */
async function refreshTokens(request: NextRequest): Promise<string[] | null> {
  const refreshToken = request.cookies.get(REFRESH_TOKEN_COOKIE)?.value;

  if (!refreshToken) {
    return null;
  }

  let response: Response;

  try {
    response = await fetch(new URL("/api/auth/refresh", request.url), {
      method: "POST",
      headers: {
        cookie: `${REFRESH_TOKEN_COOKIE}=${encodeURIComponent(refreshToken)}`,
      },
      cache: "no-store",
    });
  } catch {
    return null;
  }

  if (!response.ok) {
    return null;
  }

  const getSetCookie = (
    response.headers as Headers & { getSetCookie?: () => string[] }
  ).getSetCookie;
  const setCookies =
    typeof getSetCookie === "function" ? getSetCookie.call(response.headers) : [];

  return setCookies.length > 0 ? setCookies : null;
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (isAuthenticated(request)) {
    return pathname === "/login"
      ? NextResponse.redirect(new URL("/", request.url))
      : NextResponse.next();
  }

  // An explicit logout must not be undone by a silent restore.
  const loggedOut = request.nextUrl.searchParams.get("loggedOut") === "1";
  const setCookies = loggedOut ? null : await refreshTokens(request);

  if (setCookies) {
    return withRefreshedCookies(
      request,
      setCookies,
      pathname === "/login" ? "/" : undefined,
    );
  }

  if (pathname === "/login") {
    return NextResponse.next();
  }

  return NextResponse.redirect(new URL("/login", request.url));
}

export const config = {
  matcher: ["/", "/login", "/admin", "/admin/:path*"],
};
