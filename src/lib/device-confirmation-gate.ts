import type { DeviceCommand } from "./device-control";

export type ConfirmationGateCode =
  | "CONFIRMATION_FORBIDDEN"
  | "CONFIRMATION_MISMATCH"
  | "SAME_REQUEST";

export interface ConfirmationGateInput {
  confirmation: {
    userId: string;
    deviceId: string;
    state: DeviceCommand;
    createdInRequestId: string;
  };
  userId: string;
  requestId: string;
  requestedDeviceId: string;
  requestedState: DeviceCommand;
}

export type ConfirmationGateResult =
  | { ok: true }
  | { ok: false; code: ConfirmationGateCode; error: string };

/**
 * Validates the user, device/state, and same-request constraints on a
 * previously prepared device command. Pure so every rejection path can be
 * tested without Redis or a database.
 *
 * The caller still owns token consumption, ownership/device lookup, and the
 * live safety checks.
 */
export function evaluateConfirmationGate({
  confirmation,
  userId,
  requestId,
  requestedDeviceId,
  requestedState,
}: ConfirmationGateInput): ConfirmationGateResult {
  if (confirmation.userId !== userId) {
    return {
      ok: false,
      code: "CONFIRMATION_FORBIDDEN",
      error:
        "Confirmation does not belong to the current user. Prepare the command again.",
    };
  }

  if (
    confirmation.deviceId !== requestedDeviceId ||
    confirmation.state !== requestedState
  ) {
    return {
      ok: false,
      code: "CONFIRMATION_MISMATCH",
      error:
        "Confirmation details do not match the requested device or state. Prepare the command again.",
    };
  }

  if (confirmation.createdInRequestId === requestId) {
    return {
      ok: false,
      code: "SAME_REQUEST",
      error:
        "A command cannot be prepared and executed in the same request. Ask the user for explicit confirmation and execute only in a later request.",
    };
  }

  return { ok: true };
}
