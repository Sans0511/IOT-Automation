import test from "node:test";
import assert from "node:assert/strict";
import type { Prisma } from "@prisma/client";
import {
  buildAuditLogData,
  extractAuditScope,
  recordAuditLog,
  sanitizeAuditJson,
  summarizeToolExecution,
  type AuditWriter,
} from "./audit-log";

const CREATED_AT = new Date("2026-12-02T12:00:00.000Z");
const USER_ID = "6afc783dbd5cf518cad545cb";
const FARM_ID = "6afc823555b4ff51a7320c25";
const DEVICE_ID = "6afcd5ff265f045f0f08ec73";

function auditInput(): Parameters<typeof buildAuditLogData>[0] {
  return {
    actorType: "USER",
    userId: USER_ID,
    userEmail: "admin@iot.local",
    userRole: "ADMIN",
    sessionId: "session-1",
    requestId: "request-1",
    source: "AI_TOOL",
    action: "tool.call",
    toolName: "prepareDeviceCommand",
    farmId: FARM_ID,
    deviceId: DEVICE_ID,
    outcome: "success",
    summary: "Prepared OPEN for Solenoid Valve",
    input: {
      deviceId: DEVICE_ID,
      state: "ON",
      confirmationId: "confirmation-secret",
      password: "hunter2",
      nested: {
        accessToken: "access-secret",
        refresh_token: "refresh-secret",
      },
      brokerUrl: "mqtts://farmer:broker-password@example.test:8883",
      authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature",
      callback: "https://example.test/cb?token=query-secret&ok=1",
      note: "short note",
    },
    context: {
      deviceName: "Solenoid Valve",
      cacheDegraded: false,
    },
    durationMs: 42,
    createdAt: CREATED_AT,
  };
}

test("buildAuditLogData creates a bounded, redacted audit payload", () => {
  const input = auditInput();
  input.summary = "x".repeat(700);
  input.errorMessage = `MQTT failed for mqtts://user:secret@broker.test:8883`;
  input.durationMs = 999_999_999;

  const data = buildAuditLogData(input);
  const storedInput = data.input as Record<string, unknown>;
  const storedNested = storedInput.nested as Record<string, unknown>;

  assert.equal(data.createdAt, CREATED_AT);
  assert.equal(data.actorType, "USER");
  assert.equal(data.userId, USER_ID);
  assert.equal(data.userEmail, "admin@iot.local");
  assert.equal(data.userRole, "ADMIN");
  assert.equal(data.sessionId, "session-1");
  assert.equal(data.requestId, "request-1");
  assert.equal(data.source, "AI_TOOL");
  assert.equal(data.action, "tool.call");
  assert.equal(data.toolName, "prepareDeviceCommand");
  assert.equal(data.farmId, FARM_ID);
  assert.equal(data.deviceId, DEVICE_ID);
  assert.equal(data.outcome, "success");
  assert.equal(data.durationMs, 24 * 60 * 60 * 1_000);
  assert.equal((data.summary as string).length, 500);
  assert.match(data.summary as string, /\.\.\.$/);
  assert.doesNotMatch(data.errorMessage as string, /secret/);
  assert.match(data.errorMessage as string, /\[REDACTED\]/);

  assert.equal(storedInput.deviceId, DEVICE_ID);
  assert.equal(storedInput.state, "ON");
  assert.equal(storedInput.confirmationId, "[REDACTED]");
  assert.equal(storedInput.password, "[REDACTED]");
  assert.equal(storedNested.accessToken, "[REDACTED]");
  assert.equal(storedNested.refresh_token, "[REDACTED]");
  assert.equal(storedInput.authorization, "[REDACTED]");
  assert.doesNotMatch(storedInput.brokerUrl as string, /broker-password/);
  assert.match(storedInput.brokerUrl as string, /\[REDACTED\]/);
  assert.doesNotMatch(storedInput.callback as string, /query-secret/);
  assert.match(storedInput.callback as string, /\[REDACTED\]/);
  assert.equal(storedInput.note, "short note");
});

test("buildAuditLogData defaults to system actor and rejects invalid object ids", () => {
  const data = buildAuditLogData({
    source: "AI_CHAT",
    action: "chat.request",
    outcome: "failure",
    userId: null,
    farmId: "not-an-object-id",
    deviceId: "",
    createdAt: CREATED_AT,
  });

  assert.equal(data.actorType, "SYSTEM");
  assert.equal(data.userId, null);
  assert.equal(data.farmId, null);
  assert.equal(data.deviceId, null);
  assert.equal(data.summary, null);
  assert.equal(data.input, undefined);
  assert.equal(data.context, undefined);
});

test("sanitizeAuditJson bounds arrays, objects, depth, and cycles", () => {
  const circular: Record<string, unknown> = { name: "root" };
  circular.self = circular;
  const manyKeys = Object.fromEntries(
    Array.from({ length: 25 }, (_, index) => [`key${index}`, index]),
  );
  const sanitized = sanitizeAuditJson({
    circular,
    array: Array.from({ length: 15 }, (_, index) => index),
    manyKeys,
    deep: { a: { b: { c: { d: { value: "too deep" } } } } },
    long: "y".repeat(700),
  }) as Record<string, unknown>;

  assert.deepEqual(sanitized.circular, {
    name: "root",
    self: "[CIRCULAR]",
  });

  const array = sanitized.array as unknown[];
  assert.equal(array.length, 11);
  assert.equal(array[10], "[TRUNCATED]");

  const many = sanitized.manyKeys as Record<string, unknown>;
  assert.equal(Object.keys(many).length, 21);
  assert.equal(many.__truncated, "[TRUNCATED]");

  assert.deepEqual(sanitized.deep, {
    a: { b: { c: "[TRUNCATED]" } },
  });

  assert.equal((sanitized.long as string).length, 500);
  assert.match(sanitized.long as string, /\.\.\.$/);
});

test("recordAuditLog writes sanitized data and returns true", async () => {
  let written: Prisma.AuditLogCreateInput | null = null;
  const writer: AuditWriter = async (data) => {
    written = data;
  };

  const result = await recordAuditLog(auditInput(), { writer });

  assert.equal(result, true);
  assert.ok(written);
  assert.equal(
    (written as Prisma.AuditLogCreateInput).summary,
    "Prepared OPEN for Solenoid Valve",
  );
});

test("recordAuditLog swallows writer failures and reports false", async () => {
  const result = await recordAuditLog(auditInput(), {
    writer: async () => {
      throw new Error("database unavailable");
    },
  });

  assert.equal(result, false);
});

test("recordAuditLog times out slow writers without throwing", async () => {
  const result = await recordAuditLog(auditInput(), {
    timeoutMs: 20,
    writer: () => new Promise(() => undefined),
  });

  assert.equal(result, false);
});

test("summarizeToolExecution records success, rejection, and tool errors", () => {
  const success = summarizeToolExecution(
    "getLatestTelemetry",
    { farmId: FARM_ID },
    { deviceId: DEVICE_ID, moisture: 42 },
  );

  assert.deepEqual(success, {
    farmId: FARM_ID,
    deviceId: DEVICE_ID,
    outcome: "success",
    summary: "Latest telemetry completed",
    errorCode: null,
    errorMessage: null,
  });

  const rejected = summarizeToolExecution(
    "prepareDeviceCommand",
    { deviceId: DEVICE_ID, state: "ON" },
    { ok: false, code: "DEVICE_NOT_FOUND", error: "Device not found" },
  );

  assert.equal(rejected.outcome, "failure");
  assert.equal(rejected.deviceId, DEVICE_ID);
  assert.equal(rejected.errorCode, "DEVICE_NOT_FOUND");
  assert.equal(rejected.errorMessage, "Device not found");
  assert.match(rejected.summary, /rejected$/);

  const failed = summarizeToolExecution(
    "getRecentAlerts",
    { farmId: FARM_ID },
    undefined,
    new Error("history unavailable"),
  );

  assert.equal(failed.outcome, "error");
  assert.equal(failed.farmId, FARM_ID);
  assert.equal(failed.errorCode, "TOOL_ERROR");
  assert.equal(failed.errorMessage, "history unavailable");
  assert.match(failed.summary, /failed$/);
});

test("extractAuditScope finds nested ids but ignores malformed ids", () => {
  assert.deepEqual(
    extractAuditScope(
      { farmId: "invalid" },
      { result: { deviceId: DEVICE_ID, farmId: FARM_ID } },
    ),
    { farmId: FARM_ID, deviceId: DEVICE_ID },
  );
});
