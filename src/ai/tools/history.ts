import type { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/lib/api-auth";
import { isControllableDeviceType } from "@/lib/device-control";
import {
  HISTORY_MAX_RECORDS_PER_WINDOW,
  HISTORY_MAX_RUNTIME_DEVICES,
  resolveHistoryWindows,
  summarizeNumericHistory,
  summarizeRainHistory,
  summarizeRuntimeHistory,
  type HistoryDevice,
  type HistoryMetric,
  type HistoryPreset,
  type HistoryWindow,
  type RainHistorySummary,
  type ResolvedHistoryWindows,
  type RuntimeHistorySummary,
  type StoredHistoryRecord,
} from "@/lib/device-history";
import { logError, logWarn } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { isRainDeviceType } from "@/lib/telemetry";
import { errorMessage } from "../utils";
import {
  findAccessibleDevices,
  loadSnapshots,
  type DeviceWithFarm,
} from "./iot-data";

const MAX_DEVICES_IN_RESULT = 25;

export interface HistoricalSummaryInput {
  farmId?: string;
  deviceId?: string;
  preset?: HistoryPreset;
  hours?: number;
  days?: number;
  metric?: HistoryMetric;
  comparePrevious?: boolean;
}

export interface HistoricalWindowSummary {
  window: HistoryWindow;
  telemetry: {
    recordCount: number;
    deviceCount: number;
    truncated: boolean;
  };
  status: {
    recordCount: number;
    deviceCount: number;
    truncated: boolean;
  };
  moisture: ReturnType<typeof summarizeNumericHistory>;
  temperature: ReturnType<typeof summarizeNumericHistory>;
  rain: RainHistorySummary | null;
  runtime: RuntimeHistorySummary[];
  runtimeOmittedDeviceCount: number;
  dataQuality: {
    sparse: boolean;
    truncated: boolean;
    missing: string[];
    note: string;
  };
}

export interface HistoricalComparison {
  currentWindow: HistoryWindow;
  previousWindow: HistoryWindow;
  moistureAverageDelta: number | null;
  temperatureAverageDelta: number | null;
  rainTotalMinutesDelta: number | null;
  runtimeActiveMinutesDelta: number | null;
  note: string;
}

export interface HistoricalSummaryResult {
  generatedAt: string;
  timezone: "UTC";
  range: ResolvedHistoryWindows;
  metric: HistoryMetric;
  deviceCount: number;
  devices: HistoryDevice[];
  omittedDeviceCount: number;
  current: HistoricalWindowSummary;
  previous: HistoricalWindowSummary | null;
  comparison: HistoricalComparison | null;
  note: string;
}

interface HistoryRecordRow {
  deviceId: string;
  receivedAt: Date;
  payload: Prisma.JsonValue;
}

interface QueryResult {
  records: StoredHistoryRecord[];
  truncated: boolean;
}

interface RuntimeBoundary {
  before: StoredHistoryRecord | null;
  after: StoredHistoryRecord | null;
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function toStoredRecord(row: HistoryRecordRow | null): StoredHistoryRecord | null {
  if (!row) {
    return null;
  }

  const payload = row.payload;

  if (
    typeof payload !== "object" ||
    payload === null ||
    Array.isArray(payload)
  ) {
    return null;
  }

  return {
    deviceId: row.deviceId,
    receivedAt: row.receivedAt.toISOString(),
    payload: payload as Record<string, unknown>,
  };
}

function toHistoryDevice(device: DeviceWithFarm): HistoryDevice {
  return {
    id: device.id,
    name: device.name,
    type: device.type,
    farmId: device.farmId,
    farmName: device.farm.name,
  };
}

async function queryTelemetryRecords(
  deviceIds: string[],
  from: Date,
  to: Date,
): Promise<QueryResult> {
  if (deviceIds.length === 0) {
    return { records: [], truncated: false };
  }

  const rows = await prisma.telemetryRecord.findMany({
    where: {
      deviceId: { in: deviceIds },
      receivedAt: { gte: from, lt: to },
    },
    orderBy: { receivedAt: "desc" },
    take: HISTORY_MAX_RECORDS_PER_WINDOW + 1,
    select: {
      deviceId: true,
      receivedAt: true,
      payload: true,
    },
  });
  const truncated = rows.length > HISTORY_MAX_RECORDS_PER_WINDOW;
  const selected = truncated
    ? rows.slice(0, HISTORY_MAX_RECORDS_PER_WINDOW)
    : rows;
  const records = selected
    .map(toStoredRecord)
    .filter((record): record is StoredHistoryRecord => record !== null)
    .sort(
      (left, right) =>
        Date.parse(left.receivedAt) - Date.parse(right.receivedAt),
    );

  return { records, truncated };
}

async function queryStatusRecords(
  deviceIds: string[],
  from: Date,
  to: Date,
): Promise<QueryResult> {
  if (deviceIds.length === 0) {
    return { records: [], truncated: false };
  }

  const rows = await prisma.deviceStatusRecord.findMany({
    where: {
      deviceId: { in: deviceIds },
      receivedAt: { gte: from, lt: to },
    },
    orderBy: { receivedAt: "desc" },
    take: HISTORY_MAX_RECORDS_PER_WINDOW + 1,
    select: {
      deviceId: true,
      receivedAt: true,
      payload: true,
    },
  });
  const truncated = rows.length > HISTORY_MAX_RECORDS_PER_WINDOW;
  const selected = truncated
    ? rows.slice(0, HISTORY_MAX_RECORDS_PER_WINDOW)
    : rows;
  const records = selected
    .map(toStoredRecord)
    .filter((record): record is StoredHistoryRecord => record !== null)
    .sort(
      (left, right) =>
        Date.parse(left.receivedAt) - Date.parse(right.receivedAt),
    );

  return { records, truncated };
}

async function loadRuntimeBoundaries(
  devices: DeviceWithFarm[],
  from: Date,
  to: Date,
): Promise<Map<string, RuntimeBoundary>> {
  const selectedDevices = devices.filter((device) =>
    isControllableDeviceType(device.type),
  );
  const select = {
    deviceId: true,
    receivedAt: true,
    payload: true,
  } as const;
  const entries = await Promise.all(
    selectedDevices.map(async (device) => {
      const [beforeRow, afterRow] = await Promise.all([
        prisma.deviceStatusRecord.findFirst({
          where: {
            deviceId: device.id,
            receivedAt: { lt: from },
          },
          orderBy: { receivedAt: "desc" },
          select,
        }),
        prisma.deviceStatusRecord.findFirst({
          where: {
            deviceId: device.id,
            receivedAt: { gte: to },
          },
          orderBy: { receivedAt: "asc" },
          select,
        }),
      ]);

      return [
        device.id,
        {
          before: toStoredRecord(beforeRow),
          after: toStoredRecord(afterRow),
        },
      ] as const;
    }),
  );

  return new Map(entries);
}

function emptyWindowSummary(
  window: HistoryWindow,
  note: string,
): HistoricalWindowSummary {
  return {
    window,
    telemetry: {
      recordCount: 0,
      deviceCount: 0,
      truncated: false,
    },
    status: {
      recordCount: 0,
      deviceCount: 0,
      truncated: false,
    },
    moisture: null,
    temperature: null,
    rain: null,
    runtime: [],
    runtimeOmittedDeviceCount: 0,
    dataQuality: {
      sparse: true,
      truncated: false,
      missing: [note],
      note,
    },
  };
}

async function summarizeWindow(
  window: HistoryWindow,
  devices: DeviceWithFarm[],
  metric: HistoryMetric,
  currentActiveById: Map<string, boolean>,
): Promise<HistoricalWindowSummary> {
  const deviceIds = devices.map((device) => device.id);
  const historyDevices = devices.map(toHistoryDevice);
  const from = new Date(window.from);
  const to = new Date(window.to);
  const [telemetry, status] = await Promise.all([
    queryTelemetryRecords(deviceIds, from, to),
    queryStatusRecords(deviceIds, from, to),
  ]);

  const moisture =
    metric === "temperature"
      ? null
      : summarizeNumericHistory(telemetry.records, historyDevices, "moisture");
  const temperature =
    metric === "moisture"
      ? null
      : summarizeNumericHistory(
          telemetry.records,
          historyDevices,
          "temperature",
        );
  const rain = summarizeRainHistory(
    [...telemetry.records, ...status.records],
    historyDevices,
  );
  const allRuntimeDevices = devices.filter((device) =>
    isControllableDeviceType(device.type),
  );
  const runtimeDevices = allRuntimeDevices.slice(
    0,
    HISTORY_MAX_RUNTIME_DEVICES,
  );
  const boundaries = await loadRuntimeBoundaries(runtimeDevices, from, to);
  const runtime = summarizeRuntimeHistory(
    runtimeDevices.map((device) => ({
      device: toHistoryDevice(device),
      records: status.records.filter(
        (record) => record.deviceId === device.id,
      ),
      before: boundaries.get(device.id)?.before ?? null,
      after: boundaries.get(device.id)?.after ?? null,
      currentActive: currentActiveById.get(device.id) ?? null,
      windowFrom: window.from,
      windowTo: window.to,
    })),
  ).sort(
    (left, right) =>
      (right.activeMinutes ?? -1) - (left.activeMinutes ?? -1) ||
      left.deviceName.localeCompare(right.deviceName),
  );
  const runtimeToReturn = runtime.slice(0, HISTORY_MAX_RUNTIME_DEVICES);
  const truncated = telemetry.truncated || status.truncated;
  const devicesWithTelemetry = new Set(
    telemetry.records.map((record) => record.deviceId),
  ).size;
  const devicesWithStatus = new Set(
    status.records.map((record) => record.deviceId),
  ).size;
  const hasRainDevices = devices.some((device) =>
    isRainDeviceType(device.type),
  );
  const missing: string[] = [];

  if (telemetry.records.length === 0) {
    missing.push("No telemetry records were found in this window.");
  }

  if (
    status.records.length === 0 &&
    (runtimeDevices.length > 0 || hasRainDevices)
  ) {
    missing.push("No device status records were found in this window.");
  }

  if (
    hasRainDevices &&
    rain !== null &&
    rain.devices.every((device) => device.recordCount === 0)
  ) {
    missing.push("No rain sensor readings were found in this window.");
  }

  if (
    runtimeDevices.length > 0 &&
    runtime.every((device) => device.dataStatus === "no-data")
  ) {
    missing.push("No pump/valve status history was found in this window.");
  }

  if (allRuntimeDevices.length > runtimeDevices.length) {
    missing.push(
      `Runtime was summarized for the first ${runtimeDevices.length} of ${allRuntimeDevices.length} pump/valve devices.`,
    );
  }

  if (truncated) {
    missing.push(
      `Only the latest ${HISTORY_MAX_RECORDS_PER_WINDOW} records per message type were summarized; older records in this window were omitted.`,
    );
  }

  const sparse =
    (moisture?.sparse ?? false) ||
    (temperature?.sparse ?? false) ||
    runtime.some((device) => device.dataStatus === "sparse") ||
    (telemetry.records.length === 0 && status.records.length === 0);

  return {
    window,
    telemetry: {
      recordCount: telemetry.records.length,
      deviceCount: devicesWithTelemetry,
      truncated: telemetry.truncated,
    },
    status: {
      recordCount: status.records.length,
      deviceCount: devicesWithStatus,
      truncated: status.truncated,
    },
    moisture,
    temperature,
    rain,
    runtime: runtimeToReturn,
    runtimeOmittedDeviceCount: Math.max(
      0,
      allRuntimeDevices.length - runtimeToReturn.length,
    ),
    dataQuality: {
      sparse,
      truncated,
      missing,
      note: sparse
        ? "Sparse or missing history lowers confidence. State the limitation instead of claiming a trend."
        : "Aggregates come from sampled MQTT telemetry and full status history; timestamps are UTC.",
    },
  };
}

function delta(
  current: number | null | undefined,
  previous: number | null | undefined,
): number | null {
  if (typeof current !== "number" || typeof previous !== "number") {
    return null;
  }

  return roundTo(current - previous, 1);
}

function totalRuntimeMinutes(runtime: RuntimeHistorySummary[]): number | null {
  const values = runtime
    .map((device) => device.activeMinutes)
    .filter((value): value is number => typeof value === "number");

  if (values.length === 0) {
    return null;
  }

  return roundTo(
    values.reduce((total, value) => total + value, 0),
    1,
  );
}

function buildComparison(
  current: HistoricalWindowSummary,
  previous: HistoricalWindowSummary,
): HistoricalComparison {
  return {
    currentWindow: current.window,
    previousWindow: previous.window,
    moistureAverageDelta: delta(
      current.moisture?.average,
      previous.moisture?.average,
    ),
    temperatureAverageDelta: delta(
      current.temperature?.average,
      previous.temperature?.average,
    ),
    rainTotalMinutesDelta: delta(
      current.rain?.totalMinutes,
      previous.rain?.totalMinutes,
    ),
    runtimeActiveMinutesDelta: delta(
      totalRuntimeMinutes(current.runtime),
      totalRuntimeMinutes(previous.runtime),
    ),
    note: "Positive values mean the current window is higher than the previous window. Runtime is the sum of returned pump/valve active minutes.",
  };
}

function emptyResult(
  windows: ResolvedHistoryWindows,
  metric: HistoryMetric,
  note: string,
  devices: DeviceWithFarm[] = [],
): HistoricalSummaryResult {
  return {
    generatedAt: new Date().toISOString(),
    timezone: "UTC",
    range: windows,
    metric,
    deviceCount: devices.length,
    devices: devices.slice(0, MAX_DEVICES_IN_RESULT).map(toHistoryDevice),
    omittedDeviceCount: Math.max(0, devices.length - MAX_DEVICES_IN_RESULT),
    current: emptyWindowSummary(windows.current, note),
    previous: windows.previous
      ? emptyWindowSummary(windows.previous, note)
      : null,
    comparison: null,
    note,
  };
}

/**
 * Returns bounded historical aggregates for accessible devices.
 *
 * Raw records never leave this module. The result only contains summaries,
 * coverage limits, and short data-quality notes so the model can answer trends
 * without receiving an unbounded telemetry array.
 */
export async function getHistoricalSummary(
  user: AuthenticatedUser,
  input: HistoricalSummaryInput = {},
): Promise<HistoricalSummaryResult> {
  const preset = input.preset ?? "last_hours";
  const metric = input.metric ?? "all";
  const windows = resolveHistoryWindows({
    preset,
    hours: input.hours,
    days: input.days,
    comparePrevious: input.comparePrevious ?? false,
  });

  let devices: DeviceWithFarm[];

  try {
    devices = await findAccessibleDevices(user, {
      farmId: input.farmId,
      deviceId: input.deviceId,
    });
  } catch (error) {
    logError("ai_history_devices_failed", {
      userId: user.id,
      error: errorMessage(error),
    });

    return emptyResult(
      windows,
      metric,
      "Device access could not be checked, so historical data is unavailable.",
    );
  }

  if (devices.length === 0) {
    return emptyResult(
      windows,
      metric,
      "No accessible device matched this history request.",
    );
  }

  const currentActiveById = new Map<string, boolean>();

  try {
    const { snapshots } = await loadSnapshots(user, {
      farmId: input.farmId,
      deviceId: input.deviceId,
    });

    for (const snapshot of snapshots) {
      currentActiveById.set(snapshot.id, snapshot.runtime.active);
    }
  } catch (error) {
    // History remains useful without live runtime; only the open-ended edge
    // interval becomes more conservative.
    logWarn("ai_history_live_state_unavailable", {
      userId: user.id,
      error: errorMessage(error),
    });
  }

  try {
    const [current, previous] = await Promise.all([
      summarizeWindow(windows.current, devices, metric, currentActiveById),
      windows.previous
        ? summarizeWindow(
            windows.previous,
            devices,
            metric,
            new Map<string, boolean>(),
          )
        : Promise.resolve(null),
    ]);
    const note =
      "Historical data starts when the MQTT worker began recording. Telemetry is sampled (default once per minute); status history is not sampled. Use getLatestTelemetry for the current snapshot.";

    return {
      generatedAt: new Date().toISOString(),
      timezone: "UTC",
      range: windows,
      metric,
      deviceCount: devices.length,
      devices: devices.slice(0, MAX_DEVICES_IN_RESULT).map(toHistoryDevice),
      omittedDeviceCount: Math.max(
        0,
        devices.length - MAX_DEVICES_IN_RESULT,
      ),
      current,
      previous,
      comparison:
        previous !== null ? buildComparison(current, previous) : null,
      note,
    };
  } catch (error) {
    logError("ai_history_query_failed", {
      userId: user.id,
      error: errorMessage(error),
      preset,
      from: windows.current.from,
      to: windows.current.to,
    });

    return emptyResult(
      windows,
      metric,
      "Historical telemetry storage is unavailable right now. No trend values were invented.",
      devices,
    );
  }
}
