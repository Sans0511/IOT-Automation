import test from "node:test";
import assert from "node:assert/strict";
import {
  describeAdminFailure,
  describeAssistantFailure,
  describeDeviceCommandFailure,
  describeLoginFailure,
  describeNetworkFailure,
} from "./client-errors";
import { RequestTimeoutError } from "./client-request";

test("assistant 401 asks the user to sign in and is not retryable", () => {
  const notice = describeAssistantFailure(401, null);

  assert.equal(notice.message, "Your session expired.");
  assert.match(notice.hint, /sign in/i);
  assert.equal(notice.retryable, false);
});

test("assistant 429 explains the daily limit and reset time", () => {
  const notice = describeAssistantFailure(
    429,
    null,
    "2026-12-04T00:00:00.000Z",
  );

  assert.equal(notice.message, "Daily AI request limit reached.");
  assert.match(notice.hint, /quota resets at/i);
  assert.equal(notice.retryable, false);
});

test("assistant 429 falls back to a retry-after-reset hint", () => {
  const notice = describeAssistantFailure(429, null, null);

  assert.match(notice.hint, /after the daily reset/i);
});

test("assistant 503 surfaces configuration guidance", () => {
  const notice = describeAssistantFailure(503, null);

  assert.equal(notice.message, "The AI assistant is not configured.");
  assert.match(notice.hint, /AI_API_KEY/);
  assert.equal(notice.retryable, false);
});

test("assistant 400 is retryable and keeps the server message", () => {
  const notice = describeAssistantFailure(400, "Message is too long");

  assert.equal(notice.message, "The assistant could not accept that request.");
  assert.equal(notice.hint, "Message is too long");
  assert.equal(notice.retryable, true);
});

test("assistant 502 and 504 are temporary and retryable", () => {
  for (const status of [502, 504]) {
    const notice = describeAssistantFailure(status, null);

    assert.equal(
      notice.message,
      "The AI assistant is temporarily unavailable.",
    );
    assert.equal(notice.retryable, true);
  }
});

test("assistant unexpected statuses are retryable", () => {
  const notice = describeAssistantFailure(418, null);

  assert.equal(notice.message, "The assistant is unavailable right now.");
  assert.match(notice.hint, /418/);
  assert.equal(notice.retryable, true);
});

test("device 409 keeps the safety explanation from the server", () => {
  const notice = describeDeviceCommandFailure(409, "Rain is active");

  assert.equal(notice.message, "The command was blocked by a safety check.");
  assert.equal(notice.hint, "Rain is active");
  assert.equal(notice.retryable, true);
});

test("device 409 fallback includes a Tamil retry hint", () => {
  const notice = describeDeviceCommandFailure(409, null);

  assert.match(notice.hint, /மீண்டும்/);
});

test("device 401 is a session problem, not a retryable command error", () => {
  const notice = describeDeviceCommandFailure(401, null);

  assert.equal(notice.retryable, false);
  assert.match(notice.hint, /மீண்டும் உள்நுழையவும்/);
});

test("device 429 and 503 are retryable", () => {
  assert.equal(describeDeviceCommandFailure(429, null).retryable, true);
  assert.equal(describeDeviceCommandFailure(503, null).retryable, true);
});

test("login 401 keeps the generic credential message", () => {
  const notice = describeLoginFailure(401, null);

  assert.equal(notice.message, "Invalid email or password.");
  assert.equal(notice.retryable, true);
});

test("login 500 returns a friendly retryable message", () => {
  const notice = describeLoginFailure(500, null);

  assert.equal(notice.message, "Unable to sign in right now.");
  assert.equal(notice.retryable, true);
});

test("network timeouts are distinguished from generic network errors", () => {
  const timeout = describeNetworkFailure(new RequestTimeoutError(15_000));
  const network = describeNetworkFailure(new Error("Failed to fetch"));

  assert.equal(timeout.message, "The request took too long.");
  assert.equal(network.message, "Unable to reach the server.");
  assert.match(network.hint, /இணைப்பை/);
});

test("admin 503 reassures that changes were not saved", () => {
  const notice = describeAdminFailure(503, null);

  assert.equal(notice.message, "The server is temporarily unavailable.");
  assert.match(notice.hint, /were not saved/i);
  assert.equal(notice.retryable, true);
});

test("admin 409 keeps the conflict explanation from the server", () => {
  const notice = describeAdminFailure(409, "Email already exists");

  assert.equal(notice.message, "That change conflicts with existing data.");
  assert.equal(notice.hint, "Email already exists");
});

test("admin 401 is a session problem and is not retryable", () => {
  const notice = describeAdminFailure(401, null);

  assert.equal(notice.retryable, false);
  assert.match(notice.hint, /மீண்டும் உள்நுழையவும்/);
});
