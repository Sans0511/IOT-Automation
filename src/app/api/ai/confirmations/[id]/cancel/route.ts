import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { consumeDeviceCommandConfirmation } from "@/ai/device-confirmations";
import { badRequestResponse, unauthorizedResponse } from "@/lib/api-helpers";
import { getAuthenticatedUser } from "@/lib/api-auth";
import { recordAuditLog } from "@/lib/audit-log";

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * Cancels a prepared device command by consuming its short-lived token.
 *
 * Cancelling is a rejection, not an execution: the token is deleted so it
 * cannot be confirmed later, and the decision is recorded in the audit trail.
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
  const user = getAuthenticatedUser(request);

  if (!user) {
    return unauthorizedResponse();
  }

  const { id } = await params;
  const confirmationId = id?.trim();

  if (!confirmationId || confirmationId.length > 128) {
    return badRequestResponse("Invalid confirmation id");
  }

  const startedAt = Date.now();
  const requestId = randomUUID();
  const confirmation = await consumeDeviceCommandConfirmation(confirmationId);

  if (!confirmation) {
    return NextResponse.json({ cancelled: false }, { status: 404 });
  }

  if (confirmation.userId !== user.id) {
    await recordAuditLog({
      actorType: "USER",
      userId: user.id,
      userEmail: user.email,
      userRole: user.role,
      sessionId: null,
      requestId,
      source: "AI_CONTROL",
      action: "device.command",
      farmId: confirmation.farmId,
      deviceId: confirmation.deviceId,
      outcome: "failure",
      summary: `Device command cancellation rejected for ${confirmation.deviceId}`,
      input: { deviceId: confirmation.deviceId, state: confirmation.state },
      context: { reason: "confirmation_user_mismatch" },
      errorCode: "CONFIRMATION_FORBIDDEN",
      errorMessage: "Confirmation does not belong to the current user.",
      durationMs: Date.now() - startedAt,
    });

    return NextResponse.json({ cancelled: false }, { status: 404 });
  }

  await recordAuditLog({
    actorType: "USER",
    userId: user.id,
    userEmail: user.email,
    userRole: user.role,
    sessionId: null,
    requestId,
    source: "AI_CONTROL",
    action: "device.command",
    farmId: confirmation.farmId,
    deviceId: confirmation.deviceId,
    outcome: "failure",
    summary: `Device command cancelled by the user for ${confirmation.deviceId}`,
    input: { deviceId: confirmation.deviceId, state: confirmation.state },
    context: { reason: "user_cancelled" },
    errorCode: "CONFIRMATION_CANCELLED",
    errorMessage: "User cancelled the prepared device command.",
    durationMs: Date.now() - startedAt,
  });

  return NextResponse.json({
    cancelled: true,
    deviceId: confirmation.deviceId,
    state: confirmation.state,
  });
}
