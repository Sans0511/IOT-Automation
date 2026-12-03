import test from "node:test";
import assert from "node:assert/strict";
import { evaluateConfirmationGate } from "./device-confirmation-gate";

const USER_ID = "6afc783dbd5cf518cad545cb";
const OTHER_USER_ID = "6afc823555b4ff51a7320c25";
const DEVICE_ID = "6afcd5ff265f045f0f08ec73";
const OTHER_DEVICE_ID = "6afcd5ff265f045f0f08ec74";
const CONFIRMATION_REQUEST_ID = "request-1";
const EXECUTION_REQUEST_ID = "request-2";

function confirmation(
  overrides: Partial<Parameters<typeof evaluateConfirmationGate>[0]["confirmation"]> = {},
) {
  return {
    userId: USER_ID,
    deviceId: DEVICE_ID,
    state: "ON" as const,
    createdInRequestId: CONFIRMATION_REQUEST_ID,
    ...overrides,
  };
}

function evaluate(
  overrides: Partial<Parameters<typeof evaluateConfirmationGate>[0]> = {},
) {
  return evaluateConfirmationGate({
    confirmation: confirmation(),
    userId: USER_ID,
    requestId: EXECUTION_REQUEST_ID,
    requestedDeviceId: DEVICE_ID,
    requestedState: "ON",
    ...overrides,
  });
}

test("an exact later-turn confirmation passes the gate", () => {
  assert.deepEqual(evaluate(), { ok: true });
});

test("a confirmation from another user is forbidden", () => {
  const result = evaluate({ userId: OTHER_USER_ID });

  assert.equal(result.ok, false);

  if (!result.ok) {
    assert.equal(result.code, "CONFIRMATION_FORBIDDEN");
    assert.match(result.error, /current user/i);
  }
});

test("a different device is rejected as a mismatch", () => {
  const result = evaluate({ requestedDeviceId: OTHER_DEVICE_ID });

  assert.equal(result.ok, false);

  if (!result.ok) {
    assert.equal(result.code, "CONFIRMATION_MISMATCH");
  }
});

test("a different state is rejected as a mismatch", () => {
  const result = evaluate({ requestedState: "OFF" });

  assert.equal(result.ok, false);

  if (!result.ok) {
    assert.equal(result.code, "CONFIRMATION_MISMATCH");
  }
});

test("prepare and execute in the same request is rejected", () => {
  const result = evaluate({ requestId: CONFIRMATION_REQUEST_ID });

  assert.equal(result.ok, false);

  if (!result.ok) {
    assert.equal(result.code, "SAME_REQUEST");
    assert.match(result.error, /same request/i);
  }
});

test("ownership is checked before request and detail mismatches", () => {
  const result = evaluate({
    userId: OTHER_USER_ID,
    requestId: CONFIRMATION_REQUEST_ID,
    requestedDeviceId: OTHER_DEVICE_ID,
    requestedState: "OFF",
  });

  assert.equal(result.ok, false);

  if (!result.ok) {
    assert.equal(result.code, "CONFIRMATION_FORBIDDEN");
  }
});
