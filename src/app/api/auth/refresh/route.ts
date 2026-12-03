import { NextResponse, type NextRequest } from "next/server";
import { unauthorizedResponse } from "@/lib/api-helpers";
import {
  ACCESS_TOKEN_MAX_AGE_SECONDS,
  REFRESH_AUDIENCE,
  REFRESH_TOKEN_TTL_SECONDS,
  type RefreshTokenPayload,
  signAccessToken,
  signRefreshToken,
  verifyToken,
} from "@/lib/jwt";
import { prisma } from "@/lib/prisma";
import {
  REFRESH_ROTATION_GRACE_SECONDS,
  getRefreshSession,
  hashRefreshToken,
  refreshTokenHashMatches,
  revokeRefreshFamily,
  storeRefreshSession,
} from "@/lib/redis";

/**
 * `Secure` cookies are dropped over plain http://localhost in a production
 * build, so only enable the flag for real HTTPS origins.
 */
function isSecureRequest(request: NextRequest): boolean {
  if (process.env.NODE_ENV !== "production") {
    return false;
  }

  const hostname = request.nextUrl.hostname;

  return !(
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "[::1]"
  );
}

export async function POST(request: NextRequest) {
  const token = request.cookies.get("refresh_token")?.value;

  if (!token) {
    return unauthorizedResponse();
  }

  try {
    const payload = verifyToken<RefreshTokenPayload>(
      token,
      process.env.JWT_REFRESH_SECRET,
      REFRESH_AUDIENCE,
      REFRESH_TOKEN_TTL_SECONDS,
    );

    if (
      !payload ||
      payload.type !== "refresh" ||
      typeof payload.sub !== "string" ||
      typeof payload.familyId !== "string"
    ) {
      return unauthorizedResponse();
    }

    const session = await getRefreshSession(payload.sub);

    if (!session || session.familyId !== payload.familyId) {
      return unauthorizedResponse();
    }

    const nowSeconds = Math.floor(new Date().getTime() / 1000);
    const currentIssuedAt =
      session.issuedAtSeconds ??
      session.expiresAtSeconds - REFRESH_TOKEN_TTL_SECONDS;
    // A token replaced moments ago may still be in flight from a parallel
    // refresh or a response the browser never received. Accept it briefly
    // instead of revoking the whole family on the first mismatch.
    const withinGrace =
      typeof payload.iat === "number" &&
      currentIssuedAt - payload.iat <= REFRESH_ROTATION_GRACE_SECONDS;

    if (!refreshTokenHashMatches(token, session.tokenHash) && !withinGrace) {
      await revokeRefreshFamily(payload.familyId);
      return unauthorizedResponse();
    }

    const user = await prisma.user.findUnique({
      where: { id: payload.sub },
      select: { id: true, email: true, role: true },
    });

    if (!user) {
      return unauthorizedResponse();
    }

    const accessToken = signAccessToken({
      sub: user.id,
      email: user.email,
      role: user.role,
    });
    const refreshToken = signRefreshToken({
      sub: user.id,
      familyId: payload.familyId,
    });

    await storeRefreshSession(user.id, {
      tokenHash: hashRefreshToken(refreshToken),
      familyId: payload.familyId,
      expiresAtSeconds: nowSeconds + REFRESH_TOKEN_TTL_SECONDS,
      issuedAtSeconds: nowSeconds,
    });

    const response = NextResponse.json({ ok: true });
    const secure = isSecureRequest(request);

    response.cookies.set("access_token", accessToken, {
      httpOnly: true,
      secure,
      sameSite: "lax",
      path: "/",
      maxAge: ACCESS_TOKEN_MAX_AGE_SECONDS,
    });
    response.cookies.set("refresh_token", refreshToken, {
      httpOnly: true,
      secure,
      sameSite: "lax",
      path: "/",
      maxAge: REFRESH_TOKEN_TTL_SECONDS,
    });
    response.headers.set("Cache-Control", "no-store");

    return response;
  } catch {
    return unauthorizedResponse();
  }
}
