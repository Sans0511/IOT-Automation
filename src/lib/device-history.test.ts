import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveHistoryWindows,
  summarizeNumericHistory,
  summarizeRainHistory,
  summarizeRuntimeHistory,
  type HistoryDevice,
  type StoredHistoryRecord,
} from "./device-history";

const NOW = new Date("2026-12-02T12:00:00.000Z");

const PUMP: HistoryDevice = {
  id: "pump-1",
  name: "Pump 1",
  type: "MOTOR_PUMP",
  farmId: "farm-1",
  farmName: "Test Farm",
};

const RAIN_SENSOR: HistoryDevice = {
  id: "rain-1",
  name: "Rain Sensor",
  type: "RAIN_DETECTION",
  farmId: "farm-1",
  farmName: "Test Farm",
};

const MOISTURE_SENSOR: HistoryDevice = {
  id: "moisture-1",
  name: "Moisture Sensor",
  type: "MOISTURE_SENSOR",
  farmId: "farm-1",
  farmName: "Test Farm",
};

function record(
  deviceId: string,
  receivedAt: string,
  payload: Record<string, unknown>,
): StoredHistoryRecord {
  return { deviceId, receivedAt, payload };
}

test("today creates UTC calendar-day current and previous windows", () => {
  const windows = resolveHistoryWindows(
    { preset: "today", comparePrevious: true },
    NOW,
  );

  assert.equal(windows.timezone, "UTC");
  assert.equal(windows.current.from, "2026-12-02T00:00:00.000Z");
  assert.equal(windows.current.to, "2026-12-02T12:00:00.000Z");
  assert.equal(windows.previous?.from, "2026-12-01T00:00:00.000Z");
  assert.equal(windows.previous?.to, "2026-12-02T00:00:00.000Z");
});

test("last_hours and last_days use trailing windows", () => {
  const hours = resolveHistoryWindows(
    { preset: "last_hours", hours: 4, comparePrevious: true },
    NOW,
  );
  assert.equal(hours.current.from, "2026-12-02T08:00:00.000Z");
  assert.equal(hours.previous?.from, "2026-12-02T04:00:00.000Z");
  assert.equal(hours.previous?.to, "2026-12-02T08:00:00.000Z");

  const days = resolveHistoryWindows({ preset: "last_days", days: 2 }, NOW);
  assert.equal(days.current.from, "2026-11-30T12:00:00.000Z");
  assert.equal(days.previous, null);
});

test("numeric history returns min, max, average, and device coverage", () => {
  const summary = summarizeNumericHistory(
    [
      record("moisture-1", "2026-12-02T10:00:00.000Z", { moisture: 20 }),
      record("moisture-1", "2026-12-02T10:05:00.000Z", { moisture: 30 }),
      record("moisture-1", "2026-12-02T10:10:00.000Z", { moisture: 40 }),
      record("other", "2026-12-02T10:15:00.000Z", { moisture: 99 }),
    ],
    [MOISTURE_SENSOR],
    "moisture",
  );

  assert.ok(summary);
  assert.equal(summary.count, 3);
  assert.equal(summary.min, 20);
  assert.equal(summary.max, 40);
  assert.equal(summary.average, 30);
  assert.equal(summary.deviceCount, 1);
  assert.equal(summary.devices[0].deviceName, "Moisture Sensor");
  assert.equal(summary.sparse, false);
});

test("numeric history flags sparse readings", () => {
  const summary = summarizeNumericHistory(
    [
      record("moisture-1", "2026-12-02T10:00:00.000Z", {
        soilMoisture: "35",
      }),
    ],
    [MOISTURE_SENSOR],
    "moisture",
  );

  assert.ok(summary);
  assert.equal(summary.average, 35);
  assert.equal(summary.sparse, true);
});

test("rain history counts completed sessions and flags ongoing rain", () => {
  const summary = summarizeRainHistory(
    [
      record("rain-1", "2026-12-02T10:00:00.000Z", { raining: false }),
      record("rain-1", "2026-12-02T10:10:00.000Z", { raining: true }),
      record("rain-1", "2026-12-02T10:40:00.000Z", { state: "DRY" }),
      record("rain-1", "2026-12-02T11:00:00.000Z", { state: "RAINING" }),
    ],
    [RAIN_SENSOR],
  );

  assert.ok(summary);
  assert.equal(summary.events, 2);
  assert.equal(summary.totalMinutes, 30);
  assert.equal(summary.ongoingEventCount, 1);
  assert.equal(summary.devices[0].ongoing, true);
});

test("runtime history uses boundary records to clip pump ON time", () => {
  const [summary] = summarizeRuntimeHistory([
    {
      device: PUMP,
      records: [
        record("pump-1", "2026-12-02T12:30:00.000Z", { pumpOn: false }),
        record("pump-1", "2026-12-02T13:00:00.000Z", { pumpOn: true }),
      ],
      before: record("pump-1", "2026-12-02T11:50:00.000Z", {
        pumpOn: true,
      }),
      after: record("pump-1", "2026-12-02T14:10:00.000Z", {
        pumpOn: false,
      }),
      currentActive: null,
      windowFrom: "2026-12-02T12:00:00.000Z",
      windowTo: "2026-12-02T14:00:00.000Z",
    },
  ]);

  assert.equal(summary.activeMinutes, 90);
  assert.equal(summary.transitions, 2);
  assert.equal(summary.startedBeforeWindow, true);
  assert.equal(summary.ongoingAtWindowEnd, false);
});

test("runtime history closes an open interval with the live state", () => {
  const [summary] = summarizeRuntimeHistory([
    {
      device: PUMP,
      records: [
        record("pump-1", "2026-12-02T13:00:00.000Z", { state: "RUNNING" }),
      ],
      before: null,
      after: null,
      currentActive: true,
      windowFrom: "2026-12-02T12:00:00.000Z",
      windowTo: "2026-12-02T14:00:00.000Z",
    },
  ]);

  assert.equal(summary.activeMinutes, 60);
  assert.equal(summary.ongoingAtWindowEnd, true);
});

test("runtime history does not count the first observation as a transition", () => {
  const [summary] = summarizeRuntimeHistory([
    {
      device: PUMP,
      records: [
        record("pump-1", "2026-12-02T13:00:00.000Z", { state: "RUNNING" }),
      ],
      before: null,
      after: null,
      currentActive: true,
      windowFrom: "2026-12-02T12:00:00.000Z",
      windowTo: "2026-12-02T14:00:00.000Z",
    },
  ]);

  assert.equal(summary.transitions, 0);
});

test("runtime history does not extend an ON interval past an unknown after state", () => {
  const [summary] = summarizeRuntimeHistory([
    {
      device: PUMP,
      records: [
        record("pump-1", "2026-12-02T12:30:00.000Z", { pumpOn: false }),
        record("pump-1", "2026-12-02T13:00:00.000Z", { pumpOn: true }),
      ],
      before: record("pump-1", "2026-12-02T11:50:00.000Z", { pumpOn: true }),
      // The worker writes STALE statuses; they mean "unknown", not "off".
      after: record("pump-1", "2026-12-02T14:10:00.000Z", { state: "STALE" }),
      currentActive: null,
      windowFrom: "2026-12-02T12:00:00.000Z",
      windowTo: "2026-12-02T14:00:00.000Z",
    },
  ]);

  assert.equal(summary.activeMinutes, 30);
  assert.equal(summary.ongoingAtWindowEnd, false);
});

test("runtime history flags a before-only estimate as a lower bound", () => {
  const [summary] = summarizeRuntimeHistory([
    {
      device: PUMP,
      records: [],
      before: record("pump-1", "2026-12-02T11:50:00.000Z", { pumpOn: true }),
      after: record("pump-1", "2026-12-02T14:10:00.000Z", { state: "STALE" }),
      currentActive: null,
      windowFrom: "2026-12-02T12:00:00.000Z",
      windowTo: "2026-12-02T14:00:00.000Z",
    },
  ]);

  assert.equal(summary.activeMinutes, 0);
  assert.equal(summary.startedBeforeWindow, true);
  assert.match(summary.note, /lower bound/);
});

test("runtime history reports no data instead of inventing a duration", () => {
  const [summary] = summarizeRuntimeHistory([
    {
      device: PUMP,
      records: [],
      before: null,
      after: null,
      currentActive: null,
      windowFrom: "2026-12-02T12:00:00.000Z",
      windowTo: "2026-12-02T14:00:00.000Z",
    },
  ]);

  assert.equal(summary.activeMinutes, null);
  assert.equal(summary.dataStatus, "no-data");
});
