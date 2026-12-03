import test from "node:test";
import assert from "node:assert/strict";
import {
  buildDeviceCommandQuota,
  DEFAULT_DEVICE_COMMAND_LIMIT,
  DEVICE_COMMAND_WINDOW_SECONDS,
  getDeviceCommandLimit,
  MAX_DEVICE_COMMAND_LIMIT,
} from "./device-command-rate-limit";

test("quota allows commands up to the limit and then blocks", () => {
  const allowed = buildDeviceCommandQuota(20, 20, 42);

  assert.equal(allowed.allowed, true);
  assert.equal(allowed.remaining, 0);
  assert.equal(allowed.retryAfterSeconds, 42);
  assert.equal(allowed.degraded, false);

  const blocked = buildDeviceCommandQuota(20, 21, 42);

  assert.equal(blocked.allowed, false);
  assert.equal(blocked.remaining, 0);
});

test("quota rounds retry-after up to at least one second", () => {
  const quota = buildDeviceCommandQuota(5, 1, 0.2);

  assert.equal(quota.retryAfterSeconds, 1);
  assert.equal(quota.remaining, 4);
});

test("degraded quota still reports the configured limit", () => {
  const quota = buildDeviceCommandQuota(20, 0, DEVICE_COMMAND_WINDOW_SECONDS, true);

  assert.equal(quota.allowed, true);
  assert.equal(quota.degraded, true);
  assert.equal(quota.remaining, 20);
});

test("command limit reads the environment and clamps unsafe values", () => {
  const previous = process.env.DEVICE_COMMAND_RATE_LIMIT;

  try {
    delete process.env.DEVICE_COMMAND_RATE_LIMIT;
    assert.equal(getDeviceCommandLimit(), DEFAULT_DEVICE_COMMAND_LIMIT);

    process.env.DEVICE_COMMAND_RATE_LIMIT = "30";
    assert.equal(getDeviceCommandLimit(), 30);

    process.env.DEVICE_COMMAND_RATE_LIMIT = "0";
    assert.equal(getDeviceCommandLimit(), DEFAULT_DEVICE_COMMAND_LIMIT);

    process.env.DEVICE_COMMAND_RATE_LIMIT = "not-a-number";
    assert.equal(getDeviceCommandLimit(), DEFAULT_DEVICE_COMMAND_LIMIT);

    process.env.DEVICE_COMMAND_RATE_LIMIT = String(MAX_DEVICE_COMMAND_LIMIT + 500);
    assert.equal(getDeviceCommandLimit(), MAX_DEVICE_COMMAND_LIMIT);
  } finally {
    if (previous === undefined) {
      delete process.env.DEVICE_COMMAND_RATE_LIMIT;
    } else {
      process.env.DEVICE_COMMAND_RATE_LIMIT = previous;
    }
  }
});
