import test from "node:test";
import assert from "node:assert/strict";
import type { Prisma } from "@prisma/client";
import {
  buildSafetyAuditContext,
  evaluateDeviceSafety,
  firstSafetyMessage,
  type SafetyCondition,
} from "./device-safety";
import { recordAuditLog, type AuditWriter } from "./audit-log";
import type { DeviceMessageEnvelope } from "./telemetry";

const NOW = new Date("2026-12-02T12:00:00.000Z");
const FARM_ID = "6afc823555b4ff51a7320c25";
const PUMP_ID = "6afcd5ff265f045f0f08ec73";
const RAIN_ID = "6afd50ef6f5050ec44260c32";

function envelope(
  deviceId: string,
  kind: "status" | "telemetry",
  payload: Record<string, unknown>,
  receivedAt = NOW.toISOString(),
): DeviceMessageEnvelope {
  return {
    farmId: FARM_ID,
    deviceId,
    kind,
    payload,
    topic: `farm/${FARM_ID}/device/${deviceId}/${kind}`,
    receivedAt,
  };
}

function codeList(conditions: SafetyCondition[]): string[] {
  return conditions.map((condition) => condition.code);
}

const PUMP = {
  id: PUMP_ID,
  name: "Motor Pump",
  type: "MOTOR_PUMP",
};

const RAIN = {
  id: RAIN_ID,
  name: "Rain Detection",
  type: "RAIN_DETECTION",
};

test("healthy pump command is allowed with no blockers or warnings", () => {
  const safety = evaluateDeviceSafety({
    device: PUMP,
    command: "ON",
    status: envelope(PUMP_ID, "status", { state: "ONLINE", pumpOn: false }),
    now: NOW.getTime(),
  });

  assert.equal(safety.allowed, true);
  assert.deepEqual(safety.blockers, []);
  assert.deepEqual(safety.warnings, []);
  assert.equal(safety.currentState.state, "STOPPED");
  assert.equal(safety.requiresExplicitConfirmation, true);
  assert.equal(safety.checkedAt, NOW.toISOString());
});

test("offline devices are blocked", () => {
  const safety = evaluateDeviceSafety({
    device: PUMP,
    command: "ON",
    status: envelope(PUMP_ID, "status", { state: "OFFLINE" }),
    now: NOW.getTime(),
  });

  assert.equal(safety.allowed, false);
  assert.deepEqual(codeList(safety.blockers), ["DEVICE_OFFLINE"]);
  assert.match(safety.blockers[0].message, /offline/i);
  assert.match(safety.blockers[0].messageTa, /\p{Script=Tamil}/u);
});

test("stale status is a warning, not a blocker", () => {
  const safety = evaluateDeviceSafety({
    device: PUMP,
    command: "ON",
    status: envelope(
      PUMP_ID,
      "status",
      { state: "ONLINE", pumpOn: false },
      new Date(NOW.getTime() - 10 * 60 * 1000).toISOString(),
    ),
    now: NOW.getTime(),
  });

  assert.equal(safety.allowed, true);
  assert.deepEqual(codeList(safety.warnings), ["DEVICE_STALE"]);
  assert.equal(safety.currentState.state, "STALE");
});

test("missing live data is a warning with unknown state", () => {
  const safety = evaluateDeviceSafety({
    device: PUMP,
    command: "OFF",
    now: NOW.getTime(),
  });

  assert.equal(safety.allowed, true);
  assert.deepEqual(codeList(safety.warnings), ["NO_LIVE_DATA"]);
  assert.equal(safety.currentState.state, "NO DATA");
});

test("active rain blocks turning irrigation ON", () => {
  const safety = evaluateDeviceSafety({
    device: PUMP,
    command: "ON",
    status: envelope(PUMP_ID, "status", { state: "ONLINE", pumpOn: false }),
    rainDevices: [
      {
        ...RAIN,
        status: envelope(RAIN_ID, "status", { state: "RAINING" }),
      },
    ],
    now: NOW.getTime(),
  });

  assert.equal(safety.allowed, false);
  assert.equal(safety.rainDetected, true);
  assert.equal(safety.rainDevices.length, 1);
  assert.deepEqual(codeList(safety.blockers), ["RAIN_ACTIVE"]);
  assert.match(safety.blockers[0].message, /Rain is active/i);
});

test("active rain still allows turning irrigation OFF", () => {
  const safety = evaluateDeviceSafety({
    device: PUMP,
    command: "OFF",
    status: envelope(PUMP_ID, "status", { state: "ONLINE", pumpOn: true }),
    rainDevices: [
      {
        ...RAIN,
        status: envelope(RAIN_ID, "status", { state: "RAINING" }),
      },
    ],
    now: NOW.getTime(),
  });

  assert.equal(safety.allowed, true);
  assert.equal(safety.rainDetected, true);
  assert.deepEqual(safety.blockers, []);
});

test("stale rain data does not block irrigation", () => {
  const safety = evaluateDeviceSafety({
    device: PUMP,
    command: "ON",
    status: envelope(PUMP_ID, "status", { state: "ONLINE", pumpOn: false }),
    rainDevices: [
      {
        ...RAIN,
        status: envelope(
          RAIN_ID,
          "status",
          { state: "RAINING" },
          new Date(NOW.getTime() - 10 * 60 * 1000).toISOString(),
        ),
      },
    ],
    now: NOW.getTime(),
  });

  assert.equal(safety.allowed, true);
  assert.equal(safety.rainDetected, false);
  assert.equal(safety.rainDevices.length, 0);
});

test("redundant ON and OFF commands are blocked", () => {
  const alreadyOn = evaluateDeviceSafety({
    device: PUMP,
    command: "ON",
    status: envelope(PUMP_ID, "status", { state: "ONLINE", pumpOn: true }),
    now: NOW.getTime(),
  });
  const alreadyOff = evaluateDeviceSafety({
    device: PUMP,
    command: "OFF",
    status: envelope(PUMP_ID, "status", { state: "ONLINE", pumpOn: false }),
    now: NOW.getTime(),
  });

  assert.equal(alreadyOn.allowed, false);
  assert.deepEqual(codeList(alreadyOn.blockers), ["REDUNDANT_STATE"]);
  assert.equal(alreadyOff.allowed, false);
  assert.deepEqual(codeList(alreadyOff.blockers), ["REDUNDANT_STATE"]);
});

test("valve commands use open/closed wording and redundant checks", () => {
  const valve = {
    id: "valve-1",
    name: "Solenoid Valve",
    type: "SOLENOID_VALVE",
  };
  const safety = evaluateDeviceSafety({
    device: valve,
    command: "ON",
    status: envelope("valve-1", "status", {
      state: "ONLINE",
      valveOpen: true,
    }),
    now: NOW.getTime(),
  });

  assert.equal(safety.allowed, false);
  assert.match(safety.blockers[0].message, /already open/i);
});

test("firstSafetyMessage prefers blockers and audit context is bounded", () => {
  const safety = evaluateDeviceSafety({
    device: PUMP,
    command: "ON",
    status: envelope(PUMP_ID, "status", { state: "OFFLINE" }),
    rainDevices: [
      {
        ...RAIN,
        status: envelope(RAIN_ID, "status", { state: "RAINING" }),
      },
    ],
    now: NOW.getTime(),
  });

  assert.match(firstSafetyMessage(safety) ?? "", /offline/i);

  const audit = buildSafetyAuditContext(safety);
  assert.equal(audit.allowed, false);
  assert.equal(audit.rainDetected, true);
  assert.deepEqual(
    audit.blockers.map((item) => item.code),
    ["DEVICE_OFFLINE", "RAIN_ACTIVE"],
  );
  assert.equal(audit.currentState.state, "OFFLINE");
});

test("audit log accepts structured safety context", async () => {
  const safety = evaluateDeviceSafety({
    device: PUMP,
    command: "ON",
    status: envelope(PUMP_ID, "status", { state: "OFFLINE" }),
    now: NOW.getTime(),
  });
  let written: Prisma.AuditLogCreateInput | null = null;
  const writer: AuditWriter = async (data) => {
    written = data;
  };

  const result = await recordAuditLog(
    {
      actorType: "USER",
      userId: "6afc783dbd5cf518cad545cb",
      source: "AI_CONTROL",
      action: "device.command.prepare",
      toolName: "prepareDeviceCommand",
      farmId: FARM_ID,
      deviceId: PUMP_ID,
      outcome: "failure",
      summary: "Blocked command",
      context: { safety: buildSafetyAuditContext(safety) },
    },
    { writer },
  );

  assert.equal(result, true);
  assert.ok(written);
  const stored = (written as Prisma.AuditLogCreateInput).context as {
    safety: { allowed: boolean; blockers: Array<{ code: string }> };
  };

  assert.equal(stored.safety.allowed, false);
  assert.equal(stored.safety.blockers[0].code, "DEVICE_OFFLINE");
});
