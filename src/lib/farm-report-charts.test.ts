import test from "node:test";
import assert from "node:assert";
import {
  buildTelemetryLineSeries,
  buildOnOffBarSeries,
  buildLogsBarSeries,
  buildSummaryPieData,
} from "./farm-report-charts";

// Type‑safe test data – no `any` needed.
interface TelemetryRow {
  timestamp: string;
  deviceId: string;
  deviceName: string;
  deviceType: string;
  payload: Record<string, unknown>;
}

interface EventRow {
  timestamp: string;
  deviceId: string;
  deviceName: string;
  deviceType: string;
  state: "ON" | "OFF" | "UNKNOWN";
  source: string;
  summary: string;
}

interface LogRow {
  timestamp: string;
  source: string;
  action: string;
  toolName: string | null;
  deviceId: string | null;
  deviceName: string | null;
  outcome: "success" | "failure" | "error" | "unknown";
  summary: string | null;
  errorCode: string | null;
  durationMs: number | null;
}

// ---- buildTelemetryLineSeries ----

test("buildTelemetryLineSeries returns empty arrays for empty input", () => {
  const result = buildTelemetryLineSeries([]);
  assert.strictEqual(result.labels.length, 0);
  assert.strictEqual(result.data.length, 0);
});

test("buildTelemetryLineSeries with moisture metric extracts values", () => {
  const telemetry: TelemetryRow[] = [
    {
      timestamp: "2026-12-01T10:00:00.000Z",
      deviceId: "dev-1",
      deviceName: "Sensor A",
      deviceType: "MOISTURE_SENSOR",
      payload: { moisture: 45, temperature: 22 } as Record<string, unknown>,
    },
    {
      timestamp: "2026-12-01T11:00:00.000Z",
      deviceId: "dev-1",
      deviceName: "Sensor A",
      deviceType: "MOISTURE_SENSOR",
      payload: { moisture: 50, temperature: 23 } as Record<string, unknown>,
    },
    {
      timestamp: "2026-12-01T12:00:00.000Z",
      deviceId: "dev-1",
      deviceName: "Sensor A",
      deviceType: "MOISTURE_SENSOR",
      payload: { temperature: 24 } as Record<string, unknown>,
    },
  ];

  const result = buildTelemetryLineSeries(telemetry, "moisture");
  // Only 2 records have moisture; the third is skipped
  assert.strictEqual(result.labels.length, 2);
  assert.strictEqual(result.data.length, 2);
  assert.strictEqual(result.data[0], 45);
  assert.strictEqual(result.data[1], 50);
});

test("buildTelemetryLineSeries falls back to temperature when moisture missing", () => {
  const telemetry: TelemetryRow[] = [
    {
      timestamp: "2026-12-01T10:00:00.000Z",
      deviceId: "dev-1",
      deviceName: "Sensor A",
      deviceType: "TEMPERATURE_SENSOR",
      payload: { temperature: 22 } as Record<string, unknown>,
    },
    {
      timestamp: "2026-12-01T11:00:00.000Z",
      deviceId: "dev-1",
      deviceName: "Sensor A",
      deviceType: "TEMPERATURE_SENSOR",
      payload: { temperature: 25 } as Record<string, unknown>,
    },
  ];

  const result = buildTelemetryLineSeries(telemetry, "temperature");
  assert.strictEqual(result.labels.length, 2);
  assert.strictEqual(result.data.length, 2);
  assert.strictEqual(result.data[0], 22);
  assert.strictEqual(result.data[1], 25);
});

test("buildTelemetryLineSeries with unknown metric tries moisture then temperature", () => {
  const telemetry: TelemetryRow[] = [
    {
      timestamp: "2026-12-01T10:00:00.000Z",
      deviceId: "dev-1",
      deviceName: "Sensor A",
      deviceType: "MOISTURE_SENSOR",
      payload: { moisture: 30 } as Record<string, unknown>,
    },
    {
      timestamp: "2026-12-01T11:00:00.000Z",
      deviceId: "dev-1",
      deviceName: "Sensor A",
      deviceType: "TEMPERATURE_SENSOR",
      payload: { temperature: 28 } as Record<string, unknown>,
    },
  ];

  // Without specifying metric, it tries moisture first; first row has moisture, second row falls back to temperature.
  const result = buildTelemetryLineSeries(telemetry);
  assert.strictEqual(result.labels.length, 2);
  assert.strictEqual(result.data.length, 2);
  // First should be moisture (30), second should be temperature (28) because first had moisture but second didn't.
  assert.strictEqual(result.data[0], 30);
  assert.strictEqual(result.data[1], 28);
});

// ---- buildOnOffBarSeries ----

test("buildOnOffBarSeries returns zero counts for empty input", () => {
  const result = buildOnOffBarSeries([]);
  assert.strictEqual(result.labels[0], "ON");
  assert.strictEqual(result.labels[1], "OFF");
  assert.strictEqual(result.data[0], 0);
  assert.strictEqual(result.data[1], 0);
});

test("buildOnOffBarSeries counts ON and OFF events", () => {
  const events: EventRow[] = [
    { timestamp: "t1", deviceId: "dev-1", deviceName: "Pump", deviceType: "PUMP", state: "ON" as const, source: "HTTP", summary: "on" },
    { timestamp: "t2", deviceId: "dev-1", deviceName: "Pump", deviceType: "PUMP", state: "OFF" as const, source: "HTTP", summary: "off" },
    { timestamp: "t3", deviceId: "dev-1", deviceName: "Pump", deviceType: "PUMP", state: "ON" as const, source: "HTTP", summary: "on" },
    { timestamp: "t4", deviceId: "dev-1", deviceName: "Pump", deviceType: "PUMP", state: "UNKNOWN" as const, source: "HTTP", summary: "unknown" },
  ];

  const result = buildOnOffBarSeries(events);
  assert.strictEqual(result.data[0], 2); // ON
  assert.strictEqual(result.data[1], 1); // OFF (UNKNOWN is ignored)
});

// ---- buildLogsBarSeries ----

test("buildLogsBarSeries returns zero counts for empty input", () => {
  const result = buildLogsBarSeries([]);
  assert.strictEqual(result.labels[0], "success");
  assert.strictEqual(result.labels[1], "failure");
  assert.strictEqual(result.labels[2], "error");
  assert.strictEqual(result.data[0], 0);
  assert.strictEqual(result.data[1], 0);
  assert.strictEqual(result.data[2], 0);
});

test("buildLogsBarSeries counts outcomes", () => {
  const logs: LogRow[] = [
    { timestamp: "t1", source: "AI", action: "cmd", toolName: null, deviceId: null, deviceName: null, outcome: "success" as const, summary: "ok", errorCode: null, durationMs: 10 },
    { timestamp: "t2", source: "AI", action: "cmd", toolName: null, deviceId: null, deviceName: null, outcome: "failure" as const, summary: "fail", errorCode: "ERR", durationMs: 20 },
    { timestamp: "t3", source: "AI", action: "cmd", toolName: null, deviceId: null, deviceName: null, outcome: "success" as const, summary: "ok", errorCode: null, durationMs: 15 },
    { timestamp: "t4", source: "AI", action: "cmd", toolName: null, deviceId: null, deviceName: null, outcome: "error" as const, summary: "err", errorCode: "E01", durationMs: 5 },
    { timestamp: "t5", source: "AI", action: "cmd", toolName: null, deviceId: null, deviceName: null, outcome: "unknown" as const, summary: "unk", errorCode: null, durationMs: 1 },
  ];

  const result = buildLogsBarSeries(logs);
  assert.strictEqual(result.data[0], 2); // success
  assert.strictEqual(result.data[1], 1); // failure
  assert.strictEqual(result.data[2], 1); // error
});

// ---- buildSummaryPieData ----

test("buildSummaryPieData returns empty arrays for undefined summary", () => {
  const result = buildSummaryPieData(undefined);
  assert.strictEqual(result.labels.length, 0);
  assert.strictEqual(result.data.length, 0);
});

test("buildSummaryPieData returns correct data from summary", () => {
  const summary = {
    totalRecords: 120,
    onCount: 35,
    offCount: 22,
    telemetryCount: 45,
    auditCount: 18,
    deviceCount: 5,
  } as const;

  const result = buildSummaryPieData(summary);
  assert.strictEqual(result.labels.length, 5);
  assert.strictEqual(result.data.length, 5);
  assert.strictEqual(result.data[0], 120);
  assert.strictEqual(result.data[1], 35);
  assert.strictEqual(result.data[2], 22);
  assert.strictEqual(result.data[3], 45);
  assert.strictEqual(result.data[4], 18);
});
