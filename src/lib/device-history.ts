import type { Prisma } from "@prisma/client";
import { isControllableDeviceType } from "./device-control";
import { prisma } from "./prisma";
import {
  isRainDeviceType,
  type DeviceMessageEnvelope,
} from "./telemetry";

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_HOURS = 7 * 24;
const MAX_DAYS = 30;

/** Keep single tool calls bounded so one request cannot scan an unbounded history. */
export const HISTORY_MAX_RECORDS_PER_WINDOW = 20_000;
export const HISTORY_MAX_DEVICES_IN_SUMMARY = 10;
export const HISTORY_MAX_RUNTIME_DEVICES = 20;

export type HistoryPreset = "last_hours" | "today" | "last_days";
export type HistoryMetric = "moisture" | "temperature" | "all";

export interface HistoryWindowInput {
  preset: HistoryPreset;
  hours?: number;
  days?: number;
  comparePrevious?: boolean;
}

export interface HistoryWindow {
  from: string;
  to: string;
  label: string;
}

export interface ResolvedHistoryWindows {
  preset: HistoryPreset;
  timezone: "UTC";
  current: HistoryWindow;
  previous: HistoryWindow | null;
}

export interface HistoryDevice {
  id: string;
  name: string;
  type: string;
  farmId: string;
  farmName: string;
}

export interface StoredHistoryRecord {
  deviceId: string;
  receivedAt: string;
  payload: Record<string, unknown>;
}

export interface NumericDeviceSummary {
  deviceId: string;
  deviceName: string;
  farmId: string;
  farmName: string;
  count: number;
  min: number;
  max: number;
  average: number;
}

export interface NumericHistorySummary {
  metric: "moisture" | "temperature";
  unit: "%" | "°C";
  count: number;
  min: number;
  max: number;
  average: number;
  firstAt: string;
  lastAt: string;
  deviceCount: number;
  devices: NumericDeviceSummary[];
  omittedDeviceCount: number;
  sparse: boolean;
  note: string;
}

export interface RainDeviceSummary {
  deviceId: string;
  deviceName: string;
  farmId: string;
  farmName: string;
  recordCount: number;
  events: number;
  totalMinutes: number;
  ongoing: boolean;
  lastObservedAt: string | null;
}

export interface RainHistorySummary {
  events: number;
  totalMinutes: number;
  ongoingEventCount: number;
  deviceCount: number;
  devices: RainDeviceSummary[];
  omittedDeviceCount: number;
  note: string;
}

export interface RuntimeHistoryInput {
  device: HistoryDevice;
  records: StoredHistoryRecord[];
  before: StoredHistoryRecord | null;
  after: StoredHistoryRecord | null;
  currentActive: boolean | null;
  windowFrom: string;
  windowTo: string;
}

export type RuntimeDataStatus = "ok" | "sparse" | "no-data";

export interface RuntimeHistorySummary {
  deviceId: string;
  deviceName: string;
  farmId: string;
  farmName: string;
  type: string;
  activeMinutes: number | null;
  transitions: number;
  recordCount: number;
  dataStatus: RuntimeDataStatus;
  startedBeforeWindow: boolean;
  ongoingAtWindowEnd: boolean;
  observedFrom: string | null;
  observedTo: string | null;
  note: string;
}

function clampInteger(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }

  return Math.min(max, Math.max(min, Math.round(value)));
}

function startOfUtcDay(date: Date): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * Resolves a preset into explicit UTC windows.
 *
 * `today` means the current UTC calendar day. `last_hours` and `last_days`
 * are trailing windows ending at `now`, and their comparison window is the
 * immediately preceding window of the same length.
 */
export function resolveHistoryWindows(
  input: HistoryWindowInput,
  now = new Date(),
): ResolvedHistoryWindows {
  let current: HistoryWindow;
  let previous: HistoryWindow;

  if (input.preset === "today") {
    const todayStart = startOfUtcDay(now);
    const yesterdayStart = new Date(todayStart.getTime() - DAY_MS);

    current = {
      from: todayStart.toISOString(),
      to: now.toISOString(),
      label: "Today (UTC)",
    };
    previous = {
      from: yesterdayStart.toISOString(),
      to: todayStart.toISOString(),
      label: "Yesterday (UTC)",
    };
  } else if (input.preset === "last_days") {
    const days = clampInteger(input.days, 7, 1, MAX_DAYS);
    const span = days * DAY_MS;

    current = {
      from: new Date(now.getTime() - span).toISOString(),
      to: now.toISOString(),
      label: `Last ${days} day${days === 1 ? "" : "s"}`,
    };
    previous = {
      from: new Date(now.getTime() - span * 2).toISOString(),
      to: current.from,
      label: `Previous ${days} day${days === 1 ? "" : "s"}`,
    };
  } else {
    const hours = clampInteger(input.hours, 6, 1, MAX_HOURS);
    const span = hours * 60 * 60 * 1000;

    current = {
      from: new Date(now.getTime() - span).toISOString(),
      to: now.toISOString(),
      label: `Last ${hours} hour${hours === 1 ? "" : "s"}`,
    };
    previous = {
      from: new Date(now.getTime() - span * 2).toISOString(),
      to: current.from,
      label: `Previous ${hours} hour${hours === 1 ? "" : "s"}`,
    };
  }

  return {
    preset: input.preset,
    timezone: "UTC",
    current,
    previous: input.comparePrevious ? previous : null,
  };
}

const MOISTURE_KEYS = [
  "moisture",
  "soilMoisture",
  "soil_moisture",
  "moistureLevel",
  "moisture_level",
  "moisturePercent",
  "moisture_percent",
  "percentage",
  "value",
];

const TEMPERATURE_KEYS = [
  "temperature",
  "temp",
  "airTemperature",
  "air_temperature",
  "temperatureC",
  "temperature_celsius",
];

function readNumber(
  payload: Record<string, unknown>,
  keys: string[],
): number | null {
  for (const key of keys) {
    const raw = payload[key];
    const value =
      typeof raw === "number"
        ? raw
        : typeof raw === "string" && raw.trim() !== ""
          ? Number(raw)
          : Number.NaN;

    if (Number.isFinite(value)) {
      return value;
    }
  }

  return null;
}

function normalizeMetricValue(
  value: number,
  metric: "moisture" | "temperature",
): number {
  if (metric === "moisture") {
    return roundTo(Math.min(100, Math.max(0, value)), 0);
  }

  return roundTo(value, 1);
}

function readMetricValue(
  payload: Record<string, unknown>,
  metric: "moisture" | "temperature",
): number | null {
  const value = readNumber(
    payload,
    metric === "moisture" ? MOISTURE_KEYS : TEMPERATURE_KEYS,
  );

  return value === null ? null : normalizeMetricValue(value, metric);
}

function orderRecords(records: StoredHistoryRecord[]): StoredHistoryRecord[] {
  return [...records].sort(
    (left, right) =>
      Date.parse(left.receivedAt) - Date.parse(right.receivedAt),
  );
}

/** Summarizes numeric telemetry without returning raw readings. */
export function summarizeNumericHistory(
  records: StoredHistoryRecord[],
  devices: HistoryDevice[],
  metric: "moisture" | "temperature",
): NumericHistorySummary | null {
  const deviceById = new Map(devices.map((device) => [device.id, device]));
  const valuesByDevice = new Map<string, number[]>();
  const ordered = orderRecords(records);
  let count = 0;
  let sum = 0;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  let firstAt: string | null = null;
  let lastAt: string | null = null;

  for (const record of ordered) {
    if (!deviceById.has(record.deviceId)) {
      continue;
    }

    const value = readMetricValue(record.payload, metric);

    if (value === null) {
      continue;
    }

    const values = valuesByDevice.get(record.deviceId) ?? [];
    values.push(value);
    valuesByDevice.set(record.deviceId, values);

    count += 1;
    sum += value;
    min = Math.min(min, value);
    max = Math.max(max, value);
    firstAt ??= record.receivedAt;
    lastAt = record.receivedAt;
  }

  if (count === 0 || firstAt === null || lastAt === null) {
    return null;
  }

  const deviceSummaries = [...valuesByDevice.entries()]
    .map(([deviceId, values]): NumericDeviceSummary | null => {
      const device = deviceById.get(deviceId);

      if (!device) {
        return null;
      }

      const deviceSum = values.reduce((total, value) => total + value, 0);
      const deviceMin = values.reduce(
        (lowest, value) => Math.min(lowest, value),
        Number.POSITIVE_INFINITY,
      );
      const deviceMax = values.reduce(
        (highest, value) => Math.max(highest, value),
        Number.NEGATIVE_INFINITY,
      );

      return {
        deviceId: device.id,
        deviceName: device.name,
        farmId: device.farmId,
        farmName: device.farmName,
        count: values.length,
        min: roundTo(deviceMin, metric === "moisture" ? 0 : 1),
        max: roundTo(deviceMax, metric === "moisture" ? 0 : 1),
        average: roundTo(deviceSum / values.length, 1),
      };
    })
    .filter((summary): summary is NumericDeviceSummary => summary !== null)
    .sort(
      (left, right) =>
        right.count - left.count ||
        left.deviceName.localeCompare(right.deviceName),
    );

  const devicesToReturn = deviceSummaries.slice(
    0,
    HISTORY_MAX_DEVICES_IN_SUMMARY,
  );
  const sparse = count < 3;

  return {
    metric,
    unit: metric === "moisture" ? "%" : "°C",
    count,
    min: roundTo(min, metric === "moisture" ? 0 : 1),
    max: roundTo(max, metric === "moisture" ? 0 : 1),
    average: roundTo(sum / count, 1),
    firstAt,
    lastAt,
    deviceCount: deviceSummaries.length,
    devices: devicesToReturn,
    omittedDeviceCount: deviceSummaries.length - devicesToReturn.length,
    sparse,
    note: sparse
      ? `Sparse data: only ${count} ${metric} reading${count === 1 ? "" : "s"} in this window.`
      : `Summarized ${count} ${metric} readings from ${deviceSummaries.length} device${deviceSummaries.length === 1 ? "" : "s"}.`,
  };
}

function readBooleanValue(
  payload: Record<string, unknown>,
  keys: string[],
): boolean | null {
  for (const key of keys) {
    const raw = payload[key];

    if (typeof raw === "boolean") {
      return raw;
    }

    if (typeof raw === "string") {
      const normalized = raw.trim().toLowerCase();

      if (["true", "on", "1", "yes"].includes(normalized)) {
        return true;
      }

      if (["false", "off", "0", "no"].includes(normalized)) {
        return false;
      }
    }
  }

  return null;
}

function readState(payload: Record<string, unknown>): string {
  for (const key of ["state", "status"]) {
    const value = payload[key];

    if (typeof value === "string") {
      return value.trim().toUpperCase();
    }
  }

  return "";
}

function readRainState(payload: Record<string, unknown>): boolean | null {
  const explicit = readBooleanValue(payload, [
    "raining",
    "rain",
    "rainDetected",
    "rain_detected",
    "isRaining",
  ]);

  if (explicit !== null) {
    return explicit;
  }

  const state = readState(payload);

  if (state === "RAINING" || state === "RAIN") {
    return true;
  }

  if (
    ["DRY", "CLEAR", "NO_RAIN", "NO RAIN", "STOPPED", "OFF"].includes(state)
  ) {
    return false;
  }

  return null;
}

/** Summarizes rain sessions from rain-sensor telemetry and status history. */
export function summarizeRainHistory(
  records: StoredHistoryRecord[],
  devices: HistoryDevice[],
): RainHistorySummary | null {
  const rainDevices = devices.filter((device) => isRainDeviceType(device.type));

  if (rainDevices.length === 0) {
    return null;
  }

  const deviceById = new Map(
    rainDevices.map((device) => [device.id, device]),
  );
  const recordsByDevice = new Map<string, StoredHistoryRecord[]>();

  for (const record of records) {
    if (!deviceById.has(record.deviceId)) {
      continue;
    }

    const deviceRecords = recordsByDevice.get(record.deviceId) ?? [];
    deviceRecords.push(record);
    recordsByDevice.set(record.deviceId, deviceRecords);
  }

  const summaries = rainDevices.map((device): RainDeviceSummary => {
    const ordered = orderRecords(recordsByDevice.get(device.id) ?? []);
    let previous: boolean | null = null;
    let openSince: number | null = null;
    let events = 0;
    let totalMs = 0;
    let lastObservedAt: string | null = null;

    for (const record of ordered) {
      const state = readRainState(record.payload);
      const timestamp = Date.parse(record.receivedAt);

      if (Number.isNaN(timestamp)) {
        continue;
      }

      lastObservedAt = record.receivedAt;

      if (state === true) {
        if (previous !== true) {
          events += 1;
          openSince = timestamp;
        }
      } else if (state === false) {
        if (previous === true && openSince !== null) {
          totalMs += Math.max(0, timestamp - openSince);
          openSince = null;
        }
      }

      if (state !== null) {
        previous = state;
      }
    }

    return {
      deviceId: device.id,
      deviceName: device.name,
      farmId: device.farmId,
      farmName: device.farmName,
      recordCount: ordered.length,
      events,
      totalMinutes: roundTo(totalMs / 60_000, 1),
      ongoing: openSince !== null,
      lastObservedAt,
    };
  });

  const devicesToReturn = summaries
    .slice()
    .sort(
      (left, right) =>
        right.events - left.events ||
        right.totalMinutes - left.totalMinutes ||
        left.deviceName.localeCompare(right.deviceName),
    )
    .slice(0, HISTORY_MAX_DEVICES_IN_SUMMARY);

  return {
    events: summaries.reduce((total, summary) => total + summary.events, 0),
    totalMinutes: roundTo(
      summaries.reduce((total, summary) => total + summary.totalMinutes, 0),
      1,
    ),
    ongoingEventCount: summaries.filter((summary) => summary.ongoing).length,
    deviceCount: summaries.length,
    devices: devicesToReturn,
    omittedDeviceCount: summaries.length - devicesToReturn.length,
    note: "Only completed rain intervals contribute to totalMinutes; ongoing events are flagged separately.",
  };
}

function readActuatorState(
  payload: Record<string, unknown>,
  deviceType: string,
): boolean | null {
  const isValve = deviceType === "VALVE" || deviceType === "SOLENOID_VALVE";
  const explicit = readBooleanValue(
    payload,
    isValve ? ["valveOpen", "open", "active"] : ["pumpOn", "running", "active"],
  );

  if (explicit !== null) {
    return explicit;
  }

  const state = readState(payload);

  if (["RUNNING", "ON", "OPEN", "ACTIVE"].includes(state)) {
    return true;
  }

  if (["STOPPED", "OFF", "CLOSED", "INACTIVE"].includes(state)) {
    return false;
  }

  // OFFLINE/STALE means the actuator state is unknown, not necessarily OFF.
  return null;
}

/**
 * Estimates pump/valve ON duration from status transitions.
 *
 * Status records are discrete events, so the result is an estimate. Boundary
 * records before/after the window and the live runtime state are used to carry
 * an ON interval across the window edges.
 */
export function summarizeRuntimeHistory(
  inputs: RuntimeHistoryInput[],
): RuntimeHistorySummary[] {
  return inputs
    .filter((input) => isControllableDeviceType(input.device.type))
    .map((input): RuntimeHistorySummary => {
      const fromMs = Date.parse(input.windowFrom);
      const toMs = Date.parse(input.windowTo);
      const ordered = orderRecords(input.records).filter((record) => {
        const timestamp = Date.parse(record.receivedAt);
        return (
          !Number.isNaN(timestamp) && timestamp >= fromMs && timestamp < toMs
        );
      });
      const beforeActive = input.before
        ? readActuatorState(input.before.payload, input.device.type)
        : null;
      let current = beforeActive;
      let openSince = beforeActive === true ? fromMs : null;
      let totalMs = 0;
      let transitions = 0;
      let hasObservation = beforeActive !== null;
      let lastKnownAt = input.before?.receivedAt ?? null;

      for (const record of ordered) {
        const timestamp = Date.parse(record.receivedAt);

        if (Number.isNaN(timestamp)) {
          continue;
        }

        const state = readActuatorState(record.payload, input.device.type);
        lastKnownAt = record.receivedAt;

        if (state === null) {
          if (openSince !== null) {
            totalMs += Math.max(0, timestamp - openSince);
            openSince = null;
          }
          current = null;
          hasObservation = true;
          continue;
        }

        if (state !== current) {
          // The first observation only tells us the state; it is not a change.
          if (hasObservation) {
            transitions += 1;
          }

          if (state) {
            openSince = timestamp;
          } else if (openSince !== null) {
            totalMs += Math.max(0, timestamp - openSince);
            openSince = null;
          }

          current = state;
        } else if (state && openSince === null) {
          openSince = timestamp;
        }

        hasObservation = true;
      }

      let ongoingAtWindowEnd = current === true;

      if (openSince !== null) {
        const afterTimestamp = input.after
          ? Date.parse(input.after.receivedAt)
          : Number.NaN;
        const afterState = input.after
          ? readActuatorState(input.after.payload, input.device.type)
          : null;
        let closeAt: number;

        if (afterState === true && !Number.isNaN(afterTimestamp)) {
          // Still ON at the first observation after the window: clip at the end.
          closeAt = toMs;
          ongoingAtWindowEnd = true;
        } else if (afterState === false && !Number.isNaN(afterTimestamp)) {
          closeAt = Math.min(toMs, afterTimestamp);
          ongoingAtWindowEnd = false;
        } else if (input.currentActive !== null) {
          if (input.currentActive) {
            closeAt = toMs;
            ongoingAtWindowEnd = true;
          } else {
            const lastKnownMs = lastKnownAt ? Date.parse(lastKnownAt) : toMs;
            closeAt = Number.isNaN(lastKnownMs)
              ? toMs
              : Math.min(toMs, lastKnownMs);
            ongoingAtWindowEnd = false;
          }
        } else {
          // The state after the window is unknown; stop at the last observation.
          const lastKnownMs = lastKnownAt ? Date.parse(lastKnownAt) : toMs;
          closeAt = Number.isNaN(lastKnownMs) ? toMs : Math.min(toMs, lastKnownMs);
          ongoingAtWindowEnd = false;
        }

        totalMs += Math.max(0, closeAt - openSince);
        openSince = null;
      }

      const hasAnyObservation =
        ordered.length > 0 || input.before !== null || input.after !== null;
      const activeMinutes = hasAnyObservation
        ? roundTo(totalMs / 60_000, 1)
        : null;
      const dataStatus: RuntimeDataStatus =
        activeMinutes === null
          ? "no-data"
          : ordered.length < 2
            ? "sparse"
            : "ok";

      const notes: string[] = [];

      if (dataStatus === "no-data") {
        notes.push(
          "No status history was found for this device in the window.",
        );
      } else {
        notes.push(
          `Estimated from ${ordered.length} status record${ordered.length === 1 ? "" : "s"} and ${transitions} transition${transitions === 1 ? "" : "s"}.`,
        );

        if (ordered.length === 0) {
          notes.push(
            "No status records inside the window; duration is a lower bound from boundary observations.",
          );
        }

        if (beforeActive === true) {
          notes.push("Device was already ON at the start of the window.");
        }

        if (ongoingAtWindowEnd) {
          notes.push("Device was still ON at the end of the window.");
        }
      }

      return {
        deviceId: input.device.id,
        deviceName: input.device.name,
        farmId: input.device.farmId,
        farmName: input.device.farmName,
        type: input.device.type,
        activeMinutes,
        transitions,
        recordCount: ordered.length,
        dataStatus,
        startedBeforeWindow: beforeActive === true,
        ongoingAtWindowEnd,
        observedFrom:
          input.before?.receivedAt ?? ordered[0]?.receivedAt ?? null,
        observedTo:
          ordered[ordered.length - 1]?.receivedAt ??
          input.after?.receivedAt ??
          null,
        note: notes.join(" "),
      };
    });
}

function parseEnvelopeDate(envelope: DeviceMessageEnvelope): Date | null {
  const date = new Date(envelope.receivedAt);
  return Number.isNaN(date.getTime()) ? null : date;
}

function isObjectId(value: string): boolean {
  return /^[a-f\d]{24}$/i.test(value);
}

/**
 * Appends one MQTT telemetry envelope to MongoDB.
 *
 * Invalid topic ids or timestamps are skipped so a malformed device message
 * cannot break the live cache/SSE path.
 */
export async function persistTelemetryHistory(
  envelope: DeviceMessageEnvelope,
): Promise<boolean> {
  const receivedAt = parseEnvelopeDate(envelope);

  if (
    !receivedAt ||
    !isObjectId(envelope.farmId) ||
    !isObjectId(envelope.deviceId)
  ) {
    return false;
  }

  await prisma.telemetryRecord.create({
    data: {
      farmId: envelope.farmId,
      deviceId: envelope.deviceId,
      receivedAt,
      payload: envelope.payload as Prisma.InputJsonValue,
    },
  });

  return true;
}

/** Appends one MQTT/command status envelope to MongoDB. */
export async function persistDeviceStatusHistory(
  envelope: DeviceMessageEnvelope,
): Promise<boolean> {
  const receivedAt = parseEnvelopeDate(envelope);

  if (
    !receivedAt ||
    !isObjectId(envelope.farmId) ||
    !isObjectId(envelope.deviceId)
  ) {
    return false;
  }

  await prisma.deviceStatusRecord.create({
    data: {
      farmId: envelope.farmId,
      deviceId: envelope.deviceId,
      receivedAt,
      payload: envelope.payload as Prisma.InputJsonValue,
    },
  });

  return true;
}
