import type { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/lib/api-auth";
import {
  generateFarmReportData,
  type FarmReportData,
} from "@/lib/farm-report";
import { logWarn } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { getRedis } from "@/lib/redis";
import {
  deviceMessageKey,
  getMoisturePercent,
  isRainDeviceType,
  parseDeviceMessageEnvelope,
  resolveDeviceRuntimeStatus,
  type DeviceMessageEnvelope,
  type DeviceRuntimeStatus,
} from "@/lib/telemetry";
import type {
  TelemetryChartBucket,
  TelemetryChartData,
  TelemetryChartMetric,
  TelemetryChartPoint,
  TelemetryChartSeries,
  TelemetryChartSlice,
  TelemetryChartType,
  TelemetryChartValueKind,
} from "../types";
import {
  errorMessage,
  formatChartValue,
  readActuatorState,
  readRainState,
  readTelemetryMetricValue,
  withTimeout,
} from "../utils";

const REDIS_TIMEOUT_MS = 2_000;
const DEFAULT_MOISTURE_THRESHOLD = 30;

export interface IotMessageSummary {
  receivedAt: string;
  payload: Record<string, unknown>;
}

export interface IotDeviceSnapshot {
  id: string;
  name: string;
  type: string;
  farmId: string;
  farmName: string;
  farmLocation: string;
  runtime: DeviceRuntimeStatus;
  latestStatus: IotMessageSummary | null;
  latestTelemetry: IotMessageSummary | null;
  moisturePercent: number | null;
}

export interface IotFarmOverview {
  id: string;
  name: string;
  location: string;
  devices: IotDeviceSnapshot[];
}

export interface IotDevicesOverview {
  generatedAt: string;
  farmCount: number;
  deviceCount: number;
  farms: IotFarmOverview[];
}

export interface IotLatestTelemetry {
  generatedAt: string;
  devices: Array<
    Pick<
      IotDeviceSnapshot,
      | "id"
      | "name"
      | "type"
      | "farmId"
      | "farmName"
      | "runtime"
      | "latestStatus"
      | "latestTelemetry"
      | "moisturePercent"
    >
  >;
  note: string;
}

export type IotAlertSeverity = "critical" | "warning" | "info";

export interface IotAlert {
  id: string;
  severity: IotAlertSeverity;
  type: "offline" | "stale" | "no-data" | "rain" | "low-moisture";
  message: string;
  farmId: string;
  farmName: string;
  deviceId: string;
  deviceName: string;
  observedAt: string | null;
}

export interface IotRecentAlerts {
  generatedAt: string;
  moistureThreshold: number;
  alerts: IotAlert[];
  note: string;
}

export type DeviceWithFarm = Prisma.DeviceGetPayload<{
  include: { farm: { select: { id: true; name: true; location: true } } };
}>;

interface DeviceFilter {
  farmId?: string;
  deviceId?: string;
}

const SEVERITY_ORDER: Record<IotAlertSeverity, number> = {
  critical: 0,
  warning: 1,
  info: 2,
};

/**
 * Loads the devices the authenticated user can see.
 *
 * Reuses the same ownership rule as the HTTP APIs: admins see every farm,
 * users only see farms they own.
 */
export async function findAccessibleDevices(
  user: AuthenticatedUser,
  { farmId, deviceId }: DeviceFilter,
): Promise<DeviceWithFarm[]> {
  return prisma.device.findMany({
    where: {
      ...(farmId ? { farmId } : {}),
      ...(deviceId ? { id: deviceId } : {}),
      ...(user.role === "ADMIN" ? {} : { farm: { ownerId: user.id } }),
    },
    include: {
      farm: { select: { id: true, name: true, location: true } },
    },
    orderBy: [{ farmId: "asc" }, { createdAt: "asc" }],
  });
}

/**
 * Reads the latest status and telemetry snapshots from Redis.
 *
 * These are single-value live caches written by `server/mqttWorker.ts`.
 * Historical records live in MongoDB and are read by the history tool. Redis
 * failures degrade to "no data" rather than failing the whole tool call.
 */
async function readCachedMessages(devices: DeviceWithFarm[]): Promise<{
  status: Map<string, DeviceMessageEnvelope>;
  telemetry: Map<string, DeviceMessageEnvelope>;
  degraded: boolean;
}> {
  const status = new Map<string, DeviceMessageEnvelope>();
  const telemetry = new Map<string, DeviceMessageEnvelope>();

  if (devices.length === 0) {
    return { status, telemetry, degraded: false };
  }

  const keys: string[] = [];

  for (const device of devices) {
    keys.push(deviceMessageKey(device.farmId, device.id, "status"));
    keys.push(deviceMessageKey(device.farmId, device.id, "telemetry"));
  }

  try {
    const values = await withTimeout(
      (async () => {
        const redis = await getRedis();
        return redis.mGet(keys);
      })(),
      REDIS_TIMEOUT_MS,
      "AI IoT cache read",
    );

    devices.forEach((device, index) => {
      const statusValue = values[index * 2];
      const telemetryValue = values[index * 2 + 1];
      const statusEnvelope = statusValue
        ? parseDeviceMessageEnvelope(statusValue)
        : null;
      const telemetryEnvelope = telemetryValue
        ? parseDeviceMessageEnvelope(telemetryValue)
        : null;

      if (statusEnvelope) {
        status.set(device.id, statusEnvelope);
      }

      if (telemetryEnvelope) {
        telemetry.set(device.id, telemetryEnvelope);
      }
    });

    return { status, telemetry, degraded: false };
  } catch (error) {
    logWarn("ai_iot_cache_unavailable", {
      error: errorMessage(error),
      deviceCount: devices.length,
    });

    return { status, telemetry, degraded: true };
  }
}

function toSummary(
  envelope: DeviceMessageEnvelope | undefined,
): IotMessageSummary | null {
  if (!envelope) {
    return null;
  }

  return {
    receivedAt: envelope.receivedAt,
    payload: envelope.payload,
  };
}

export async function loadSnapshots(
  user: AuthenticatedUser,
  filter: DeviceFilter,
): Promise<{ snapshots: IotDeviceSnapshot[]; degraded: boolean }> {
  const devices = await findAccessibleDevices(user, filter);
  const messages = await readCachedMessages(devices);

  const snapshots = devices.map((device): IotDeviceSnapshot => {
    const status = messages.status.get(device.id);
    const telemetry = messages.telemetry.get(device.id);

    return {
      id: device.id,
      name: device.name,
      type: device.type,
      farmId: device.farmId,
      farmName: device.farm.name,
      farmLocation: device.farm.location,
      runtime: resolveDeviceRuntimeStatus(device.type, status, telemetry),
      latestStatus: toSummary(status),
      latestTelemetry: toSummary(telemetry),
      moisturePercent: getMoisturePercent(telemetry),
    };
  });

  return { snapshots, degraded: messages.degraded };
}

/** Returns farms and devices with their latest known runtime state. */
export async function getDevicesOverview(
  user: AuthenticatedUser,
  { farmId }: { farmId?: string } = {},
): Promise<IotDevicesOverview> {
  const { snapshots } = await loadSnapshots(user, { farmId });
  const farms = new Map<string, IotFarmOverview>();

  for (const snapshot of snapshots) {
    const existing = farms.get(snapshot.farmId);

    if (existing) {
      existing.devices.push(snapshot);
      continue;
    }

    farms.set(snapshot.farmId, {
      id: snapshot.farmId,
      name: snapshot.farmName,
      location: snapshot.farmLocation,
      devices: [snapshot],
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    farmCount: farms.size,
    deviceCount: snapshots.length,
    farms: [...farms.values()],
  };
}

/** Returns the latest cached status/telemetry plus optional moisture values. */
export async function getLatestTelemetry(
  user: AuthenticatedUser,
  { farmId, deviceId }: DeviceFilter = {},
): Promise<IotLatestTelemetry> {
  const { snapshots, degraded } = await loadSnapshots(user, {
    farmId,
    deviceId,
  });

  const note = degraded
    ? "Redis cache is unavailable right now, so live status/telemetry could not be read. No values were invented."
    : snapshots.length === 0
      ? "No accessible device matched this request."
      : "This is the latest cached snapshot per device. Use getHistoricalSummary for trends, rain events, or pump/valve runtime.";

  return {
    generatedAt: new Date().toISOString(),
    devices: snapshots.map((snapshot) => ({
      id: snapshot.id,
      name: snapshot.name,
      type: snapshot.type,
      farmId: snapshot.farmId,
      farmName: snapshot.farmName,
      runtime: snapshot.runtime,
      latestStatus: snapshot.latestStatus,
      latestTelemetry: snapshot.latestTelemetry,
      moisturePercent: snapshot.moisturePercent,
    })),
    note,
  };
}

function clampMoistureThreshold(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return DEFAULT_MOISTURE_THRESHOLD;
  }

  return Math.min(100, Math.max(0, Math.round(value)));
}

/**
 * Derives alerts from cached device snapshots.
 *
 * There is no alerts collection yet, so this is computed at request time from
 * the same runtime-state rules the dashboard uses.
 */
export async function getRecentAlerts(
  user: AuthenticatedUser,
  {
    farmId,
    moistureThreshold,
  }: { farmId?: string; moistureThreshold?: number } = {},
): Promise<IotRecentAlerts> {
  const { snapshots, degraded } = await loadSnapshots(user, { farmId });
  const threshold = clampMoistureThreshold(moistureThreshold);
  const alerts: IotAlert[] = [];

  for (const snapshot of snapshots) {
    const observedAt =
      snapshot.latestTelemetry?.receivedAt ??
      snapshot.latestStatus?.receivedAt ??
      null;
    const base = {
      farmId: snapshot.farmId,
      farmName: snapshot.farmName,
      deviceId: snapshot.id,
      deviceName: snapshot.name,
      observedAt,
    };

    if (snapshot.runtime.state === "OFFLINE") {
      alerts.push({
        id: `offline:${snapshot.id}`,
        severity: "warning",
        type: "offline",
        message: `${snapshot.name} on ${snapshot.farmName} is offline.`,
        ...base,
      });
    } else if (snapshot.runtime.state === "STALE") {
      alerts.push({
        id: `stale:${snapshot.id}`,
        severity: "warning",
        type: "stale",
        message: `${snapshot.name} on ${snapshot.farmName} has not reported recently.`,
        ...base,
      });
    } else if (snapshot.runtime.state === "NO DATA") {
      alerts.push({
        id: `no-data:${snapshot.id}`,
        severity: "info",
        type: "no-data",
        message: `${snapshot.name} on ${snapshot.farmName} has no cached reading yet.`,
        ...base,
      });
    }

    if (snapshot.runtime.state === "RAINING") {
      alerts.push({
        id: `rain:${snapshot.id}`,
        severity: "info",
        type: "rain",
        message: `${snapshot.name} on ${snapshot.farmName} reports rain.`,
        ...base,
      });
    }

    if (
      snapshot.moisturePercent !== null &&
      snapshot.moisturePercent < threshold
    ) {
      const critical = snapshot.moisturePercent <= Math.max(0, threshold - 15);

      alerts.push({
        id: `low-moisture:${snapshot.id}`,
        severity: critical ? "critical" : "warning",
        type: "low-moisture",
        message: `${snapshot.name} on ${snapshot.farmName} reads ${snapshot.moisturePercent}% soil moisture (threshold ${threshold}%).`,
        ...base,
      });
    }
  }

  alerts.sort(
    (left, right) =>
      SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity] ||
      left.deviceName.localeCompare(right.deviceName),
  );

  const note = degraded
    ? "Redis cache is unavailable right now, so alerts could not be evaluated from live snapshots."
    : "Alerts are derived at request time from cached device snapshots; no alert history is stored.";

  return {
    generatedAt: new Date().toISOString(),
    moistureThreshold: threshold,
    alerts,
    note,
  };
}

const TELEMETRY_CHART_MAX_ROWS = 5_000;
const TELEMETRY_CHART_MAX_STATUS_ROWS = 5_000;
const TELEMETRY_CHART_MAX_POINTS = 120;

const CHART_PUMP_TYPES = new Set(["PUMP", "MOTOR_PUMP"]);
const CHART_VALVE_TYPES = new Set(["VALVE", "SOLENOID_VALVE"]);

const IST_OFFSET_MS = 330 * 60_000;
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

export interface TelemetryChartInput {
  farmId?: string;
  deviceId?: string;
  from?: string;
  to?: string;
  metric?: TelemetryChartMetric;
  /** Payload key to read when `metric` is `custom`. */
  metricKey?: string;
  chartType?: TelemetryChartType;
  bucket?: TelemetryChartBucket;
  /** Unit label for custom metrics. */
  unit?: string;
}

interface ChartMetricSpec {
  metric: TelemetryChartMetric;
  label: string;
  valueKind: TelemetryChartValueKind;
  unit: string;
  chartType: TelemetryChartType;
  bucket: TelemetryChartBucket;
  source: "telemetry" | "status" | "rain";
  deviceTypes: Set<string> | null;
}

interface ChartRecord {
  deviceId: string;
  at: string;
  payload: Record<string, unknown>;
}

function humanizeMetricKey(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim();

  return words.length > 0
    ? words.charAt(0).toUpperCase() + words.slice(1)
    : "Custom metric";
}

function resolveChartSpec(input: TelemetryChartInput): ChartMetricSpec {
  const chartType: TelemetryChartType =
    input.chartType === "pie" ? "pie" : "line";
  const base = {
    chartType,
    deviceTypes: null,
  };

  switch (input.metric) {
    case "temperature":
      return {
        ...base,
        metric: "temperature",
        label: "Temperature",
        valueKind: "numeric",
        unit: "°C",
        bucket: input.bucket ?? "raw",
        source: "telemetry",
      };
    case "pump_state":
      return {
        ...base,
        metric: "pump_state",
        label: "Pump status",
        valueKind: "state",
        unit: "",
        bucket: "raw",
        source: "status",
        deviceTypes: CHART_PUMP_TYPES,
      };
    case "valve_state":
      return {
        ...base,
        metric: "valve_state",
        label: "Solenoid valve status",
        valueKind: "state",
        unit: "",
        bucket: "raw",
        source: "status",
        deviceTypes: CHART_VALVE_TYPES,
      };
    case "rain_state":
      return {
        ...base,
        metric: "rain_state",
        label: "Rain status",
        valueKind: "state",
        unit: "",
        bucket: "raw",
        source: "rain",
      };
    case "rain_events":
      return {
        ...base,
        metric: "rain_events",
        label: "Rain events",
        valueKind: "count",
        unit: "events",
        bucket: input.bucket ?? "day",
        source: "rain",
      };
    case "custom": {
      const key = input.metricKey?.trim() || "value";

      return {
        ...base,
        metric: "custom",
        label: humanizeMetricKey(key),
        valueKind: "numeric",
        unit: input.unit?.trim() ?? "",
        bucket: input.bucket ?? "raw",
        source: "telemetry",
      };
    }
    default:
      return {
        ...base,
        metric: "moisture",
        label: "Soil moisture",
        valueKind: "numeric",
        unit: "%",
        bucket: input.bucket ?? "raw",
        source: "telemetry",
      };
  }
}

function chartFailure(
  generatedAt: string,
  input: TelemetryChartInput,
  spec: ChartMetricSpec,
  message: string,
): TelemetryChartData {
  return {
    generatedAt,
    metric: spec.metric,
    metricLabel: spec.label,
    valueKind: spec.valueKind,
    chartType: spec.chartType,
    bucket: spec.bucket,
    unit: spec.unit,
    filters: {
      farmId: input.farmId ?? "",
      farmName: "",
      deviceId: input.deviceId ?? null,
      deviceName: null,
      from: input.from ?? generatedAt,
      to: input.to ?? generatedAt,
      include: spec.source === "telemetry" ? "telemetry" : "all",
    },
    series: [],
    slices: [],
    pointCount: 0,
    truncated: false,
    note: message,
    error: message,
  };
}

function downsampleChartPoints(
  points: TelemetryChartPoint[],
  maxPoints: number,
): TelemetryChartPoint[] {
  if (points.length <= maxPoints) {
    return points;
  }

  const step = (points.length - 1) / (maxPoints - 1);

  return Array.from(
    { length: maxPoints },
    (_, index) => points[Math.round(index * step)],
  );
}

/** State charts only need the points where the value actually changes. */
function dedupeStatePoints(
  points: TelemetryChartPoint[],
): TelemetryChartPoint[] {
  const deduped: TelemetryChartPoint[] = [];
  let previous: number | null = null;

  for (const point of points) {
    if (previous === null || point.value !== previous) {
      deduped.push(point);
      previous = point.value;
    }
  }

  return deduped;
}

function startOfIstBucket(
  iso: string,
  bucket: "hour" | "day",
): number | null {
  const time = Date.parse(iso);

  if (!Number.isFinite(time)) {
    return null;
  }

  const size = bucket === "day" ? DAY_MS : HOUR_MS;

  return Math.floor((time + IST_OFFSET_MS) / size) * size - IST_OFFSET_MS;
}

function aggregateNumericPoints(
  points: TelemetryChartPoint[],
  bucket: "hour" | "day",
  unit: string,
): TelemetryChartPoint[] {
  const groups = new Map<number, { sum: number; count: number }>();

  for (const point of points) {
    const start = startOfIstBucket(point.at, bucket);

    if (start === null) {
      continue;
    }

    const group = groups.get(start) ?? { sum: 0, count: 0 };
    group.sum += point.value;
    group.count += 1;
    groups.set(start, group);
  }

  return [...groups.entries()]
    .sort(([left], [right]) => left - right)
    .map(([start, group]) => {
      const value = group.sum / group.count;

      return {
        at: new Date(start).toISOString(),
        value,
        label: formatChartValue(value, unit, "numeric"),
      };
    });
}

function buildRainEventPoints(
  records: ChartRecord[],
  bucket: TelemetryChartBucket,
  unit: string,
): TelemetryChartPoint[] {
  const ordered = records
    .slice()
    .sort((left, right) => Date.parse(left.at) - Date.parse(right.at));
  const counts = new Map<number, number>();
  const raw: TelemetryChartPoint[] = [];
  let previous: boolean | null = null;

  for (const record of ordered) {
    const raining = readRainState(record.payload);

    if (raining === null) {
      continue;
    }

    if (raining && previous !== true) {
      if (bucket === "raw") {
        raw.push({ at: record.at, value: 1, label: "1 event" });
      } else {
        const start = startOfIstBucket(record.at, bucket);

        if (start !== null) {
          counts.set(start, (counts.get(start) ?? 0) + 1);
        }
      }
    }

    previous = raining;
  }

  if (bucket === "raw") {
    return raw;
  }

  return [...counts.entries()]
    .sort(([left], [right]) => left - right)
    .map(([start, count]) => ({
      at: new Date(start).toISOString(),
      value: count,
      label: formatChartValue(count, unit, "count"),
    }));
}

function buildChartSlices(
  series: TelemetryChartSeries[],
  spec: ChartMetricSpec,
): TelemetryChartSlice[] {
  if (spec.valueKind === "state") {
    const counts = new Map<string, number>();

    for (const item of series) {
      for (const point of item.points) {
        const label = point.label ?? String(point.value);
        counts.set(label, (counts.get(label) ?? 0) + 1);
      }
    }

    return [...counts.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([label, value]) => ({
        label,
        value,
        display: `${value} change${value === 1 ? "" : "s"}`,
      }));
  }

  if (spec.metric === "rain_events") {
    return series
      .map((item) => {
        const value = item.points.reduce(
          (total, point) => total + point.value,
          0,
        );

        return {
          label: item.deviceName,
          value,
          display: formatChartValue(value, spec.unit, "count"),
        };
      })
      .filter((slice) => slice.value > 0);
  }

  return series
    .map((item) => {
      if (item.points.length === 0) {
        return null;
      }

      const value =
        item.points.reduce((total, point) => total + point.value, 0) /
        item.points.length;

      return {
        label: item.deviceName,
        value,
        display: formatChartValue(value, spec.unit, "numeric"),
      };
    })
    .filter((slice): slice is TelemetryChartSlice => slice !== null)
    .sort((left, right) => right.value - left.value);
}

function buildChartNote({
  spec,
  series,
  slices,
  pointCount,
  plottedCount,
  bucket,
  truncated,
}: {
  spec: ChartMetricSpec;
  series: TelemetryChartSeries[];
  slices: TelemetryChartSlice[];
  pointCount: number;
  plottedCount: number;
  bucket: TelemetryChartBucket;
  truncated: boolean;
}): string {
  if (series.length === 0) {
    if (spec.metric === "pump_state") {
      return "No pump status records were found in this window.";
    }

    if (spec.metric === "valve_state") {
      return "No solenoid valve status records were found in this window.";
    }

    if (spec.source === "rain") {
      return "No rain readings were found in this window.";
    }

    return `No ${spec.label.toLowerCase()} readings were found in this window.`;
  }

  const parts: string[] = [];

  if (spec.metric === "rain_events") {
    parts.push(
      `Counted ${pointCount} rain event${pointCount === 1 ? "" : "s"} across ${series.length} device${series.length === 1 ? "" : "s"}`,
    );

    if (bucket !== "raw") {
      parts.push(`grouped by IST ${bucket}`);
    }
  } else if (spec.valueKind === "state") {
    parts.push(
      `Showing ${plottedCount} state change${plottedCount === 1 ? "" : "s"} across ${series.length} device${series.length === 1 ? "" : "s"} from stored device status history`,
    );
  } else {
    parts.push(
      `Showing ${plottedCount} plotted point${plottedCount === 1 ? "" : "s"} from ${pointCount} ${spec.label.toLowerCase()} reading${pointCount === 1 ? "" : "s"} across ${series.length} device${series.length === 1 ? "" : "s"}`,
    );

    if (bucket !== "raw") {
      parts.push(`averaged into IST ${bucket} buckets`);
    }
  }

  if (spec.chartType === "pie" && slices.length > 0) {
    parts.push(
      `pie slices summarize ${spec.valueKind === "state" ? "state changes" : "the series"}`,
    );
  }

  if (truncated) {
    parts.push("the window was capped at the fetch limit");
  }

  return `${parts.join("; ")}.`;
}

/** Loads raw status rows for state and rain charts, bounded per request. */
async function loadChartStatusRecords(
  farmId: string,
  deviceId: string | null,
  from: string,
  to: string,
): Promise<{ records: ChartRecord[]; truncated: boolean }> {
  const rows = await prisma.deviceStatusRecord.findMany({
    where: {
      farmId,
      ...(deviceId ? { deviceId } : {}),
      receivedAt: { gte: new Date(from), lte: new Date(to) },
    },
    orderBy: { receivedAt: "desc" },
    take: TELEMETRY_CHART_MAX_STATUS_ROWS + 1,
    select: { deviceId: true, receivedAt: true, payload: true },
  });
  const truncated = rows.length > TELEMETRY_CHART_MAX_STATUS_ROWS;
  const selected = truncated
    ? rows.slice(0, TELEMETRY_CHART_MAX_STATUS_ROWS)
    : rows;
  const records = selected
    .map((row): ChartRecord => ({
      deviceId: row.deviceId,
      at: row.receivedAt.toISOString(),
      payload:
        typeof row.payload === "object" &&
        row.payload !== null &&
        !Array.isArray(row.payload)
          ? (row.payload as Record<string, unknown>)
          : {},
    }))
    .sort((left, right) => Date.parse(left.at) - Date.parse(right.at));

  return { records, truncated };
}

/**
 * Returns a bounded, data-driven chart for the inline chart card.
 *
 * The requested metric decides which records are read: numeric telemetry for
 * moisture/temperature/custom keys, stored status records for pump/valve state,
 * and rain-sensor telemetry plus status for rain state/events. Farm/device
 * access and the date window reuse the report pipeline.
 */
export async function getTelemetryChart(
  user: AuthenticatedUser,
  input: TelemetryChartInput = {},
): Promise<TelemetryChartData> {
  const generatedAt = new Date().toISOString();
  const spec = resolveChartSpec(input);

  let devices: DeviceWithFarm[];

  try {
    devices = await findAccessibleDevices(user, {
      farmId: input.farmId,
      deviceId: input.deviceId,
    });
  } catch (error) {
    logWarn("ai_telemetry_chart_devices_failed", {
      userId: user.id,
      error: errorMessage(error),
    });

    return chartFailure(
      generatedAt,
      input,
      spec,
      "Device access could not be checked.",
    );
  }

  const farmId = input.farmId ?? devices[0]?.farmId;

  if (!farmId || devices.length === 0) {
    return chartFailure(
      generatedAt,
      input,
      spec,
      "No accessible device matched this chart request.",
    );
  }

  let report: FarmReportData | null;

  try {
    report = await generateFarmReportData({
      farmId,
      deviceId: input.deviceId ?? null,
      from: input.from ?? null,
      to: input.to ?? null,
      include: "telemetry",
      maxTelemetryRows: TELEMETRY_CHART_MAX_ROWS,
    });
  } catch (error) {
    logWarn("ai_telemetry_chart_query_failed", {
      userId: user.id,
      farmId,
      error: errorMessage(error),
    });

    return chartFailure(
      generatedAt,
      input,
      spec,
      "Telemetry history is unavailable right now.",
    );
  }

  if (!report) {
    return chartFailure(
      generatedAt,
      input,
      spec,
      "Farm telemetry could not be loaded.",
    );
  }

  const deviceById = new Map(devices.map((device) => [device.id, device]));
  const telemetryRecords: ChartRecord[] = report.telemetry.map((row) => ({
    deviceId: row.deviceId,
    at: row.timestamp,
    payload: row.payload,
  }));

  let statusRecords: ChartRecord[] = [];
  let statusTruncated = false;

  if (spec.source === "status" || spec.source === "rain") {
    try {
      const loaded = await loadChartStatusRecords(
        report.filters.farmId,
        report.filters.deviceId,
        report.filters.from,
        report.filters.to,
      );
      statusRecords = loaded.records;
      statusTruncated = loaded.truncated;
    } catch (error) {
      logWarn("ai_telemetry_chart_status_failed", {
        userId: user.id,
        farmId,
        error: errorMessage(error),
      });

      return chartFailure(
        generatedAt,
        input,
        spec,
        "Device status history is unavailable right now.",
      );
    }
  }

  let bucket = spec.bucket;

  if (spec.metric === "rain_events" && input.bucket === undefined) {
    const span = Date.parse(report.filters.to) - Date.parse(report.filters.from);
    bucket = span > 0 && span <= 2 * DAY_MS ? "hour" : "day";
  }

  const seriesById = new Map<string, TelemetryChartSeries>();
  let pointCount = 0;

  const addPoint = (device: DeviceWithFarm, point: TelemetryChartPoint) => {
    const series = seriesById.get(device.id) ?? {
      deviceId: device.id,
      deviceName: device.name,
      deviceType: device.type,
      farmId: device.farmId,
      farmName: device.farm.name,
      points: [],
    };

    series.points.push(point);
    seriesById.set(device.id, series);
  };

  if (spec.source === "status") {
    for (const record of statusRecords) {
      const device = deviceById.get(record.deviceId);

      if (!device || (spec.deviceTypes && !spec.deviceTypes.has(device.type))) {
        continue;
      }

      const active = readActuatorState(record.payload, device.type);

      if (active === null) {
        continue;
      }

      const isValve =
        device.type === "VALVE" || device.type === "SOLENOID_VALVE";

      addPoint(device, {
        at: record.at,
        value: active ? 1 : 0,
        label: active
          ? isValve
            ? "OPEN"
            : "ON"
          : isValve
            ? "CLOSED"
            : "OFF",
      });
      pointCount += 1;
    }
  } else if (spec.source === "rain") {
    const rainDevices = devices.filter((device) =>
      isRainDeviceType(device.type),
    );
    const rainDeviceIds = new Set(rainDevices.map((device) => device.id));
    const rainRecords = [...telemetryRecords, ...statusRecords]
      .filter((record) => rainDeviceIds.has(record.deviceId))
      .sort((left, right) => Date.parse(left.at) - Date.parse(right.at));

    if (spec.metric === "rain_events") {
      const recordsByDevice = new Map<string, ChartRecord[]>();

      for (const record of rainRecords) {
        const list = recordsByDevice.get(record.deviceId) ?? [];
        list.push(record);
        recordsByDevice.set(record.deviceId, list);
      }

      for (const device of rainDevices) {
        const points = buildRainEventPoints(
          recordsByDevice.get(device.id) ?? [],
          bucket,
          spec.unit,
        );

        for (const point of points) {
          addPoint(device, point);
          pointCount += point.value;
        }
      }
    } else {
      for (const record of rainRecords) {
        const device = deviceById.get(record.deviceId);
        const raining = readRainState(record.payload);

        if (!device || raining === null) {
          continue;
        }

        addPoint(device, {
          at: record.at,
          value: raining ? 1 : 0,
          label: raining ? "RAINING" : "DRY",
        });
        pointCount += 1;
      }
    }
  } else {
    for (const record of telemetryRecords) {
      const device = deviceById.get(record.deviceId);

      if (!device) {
        continue;
      }

      const value = readTelemetryMetricValue(
        record.payload,
        spec.metric,
        input.metricKey,
      );

      if (value === null) {
        continue;
      }

      addPoint(device, {
        at: record.at,
        value,
        label: formatChartValue(value, spec.unit, "numeric"),
      });
      pointCount += 1;
    }
  }

  const series = [...seriesById.values()]
    .map((item) => {
      const ordered = item.points
        .slice()
        .sort((left, right) => Date.parse(left.at) - Date.parse(right.at));

      if (spec.valueKind === "state") {
        return {
          ...item,
          points: downsampleChartPoints(
            dedupeStatePoints(ordered),
            TELEMETRY_CHART_MAX_POINTS,
          ),
        };
      }

      if (spec.valueKind === "numeric" && bucket !== "raw") {
        return {
          ...item,
          points: aggregateNumericPoints(ordered, bucket, spec.unit),
        };
      }

      return {
        ...item,
        points: downsampleChartPoints(ordered, TELEMETRY_CHART_MAX_POINTS),
      };
    })
    .filter((item) => item.points.length > 0)
    .sort((left, right) => left.deviceName.localeCompare(right.deviceName));

  const slices = buildChartSlices(series, spec).sort(
    (left, right) => right.value - left.value,
  );
  const truncated =
    report.summary.telemetryCount >= TELEMETRY_CHART_MAX_ROWS ||
    statusTruncated;
  const plottedCount = series.reduce(
    (total, item) => total + item.points.length,
    0,
  );
  const note = buildChartNote({
    spec,
    series,
    slices,
    pointCount,
    plottedCount,
    bucket,
    truncated,
  });

  return {
    generatedAt,
    metric: spec.metric,
    metricLabel: spec.label,
    valueKind: spec.valueKind,
    chartType: spec.chartType,
    bucket,
    unit: spec.unit,
    filters: {
      farmId: report.filters.farmId,
      farmName: report.filters.farmName,
      deviceId: report.filters.deviceId,
      deviceName: report.filters.deviceName,
      from: report.filters.from,
      to: report.filters.to,
      include: spec.source === "telemetry" ? "telemetry" : "all",
    },
    series,
    slices,
    pointCount,
    truncated,
    note,
  };
}
