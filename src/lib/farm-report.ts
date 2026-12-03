import { prisma } from "./prisma";

export type FarmReportInclude = "telemetry" | "all";

export interface FarmReportOptions {
  farmId: string;
  deviceId?: string | null;
  from?: string | null;
  to?: string | null;
  maxTelemetryRows?: number;
  maxLogsRows?: number;
  include?: FarmReportInclude | null;
}

export interface FarmReportEvent {
  timestamp: string;
  deviceId: string;
  deviceName: string;
  deviceType: string;
  state: "ON" | "OFF" | "UNKNOWN";
  source: string;
  summary: string;
}

export interface FarmReportLogItem {
  timestamp: string;
  source: string;
  action: string;
  toolName: string | null;
  deviceId: string | null;
  deviceName: string | null;
  outcome: string;
  summary: string | null;
  errorCode: string | null;
  durationMs: number | null;
}

export interface FarmReportTelemetryRow {
  timestamp: string;
  deviceId: string;
  deviceName: string;
  deviceType: string;
  payload: Record<string, unknown>;
}

export interface FarmReportData {
  filters: {
    farmId: string;
    farmName: string;
    deviceId: string | null;
    deviceName: string | null;
    from: string;
    to: string;
    include: FarmReportInclude;
  };
  summary: {
    totalRecords: number;
    onCount: number;
    offCount: number;
    telemetryCount: number;
    auditCount: number;
    deviceCount: number;
  };
  onOffEvents: FarmReportEvent[];
  logs: FarmReportLogItem[];
  telemetry: FarmReportTelemetryRow[];
}

const DEFAULT_DAYS = 7;
const MAX_DAYS = 90;
const DEFAULT_MAX_ROWS = 1000;

function parseDateRange(from?: string | null, to?: string | null) {
  const now = new Date();
  const toDate = to ? new Date(to) : now;
  const validTo = Number.isNaN(toDate.getTime()) ? now : toDate;

  const defaultFrom = new Date(validTo.getTime() - DEFAULT_DAYS * 24 * 60 * 60 * 1000);
  const fromDate = from ? new Date(from) : defaultFrom;
  const validFrom = Number.isNaN(fromDate.getTime()) ? defaultFrom : fromDate;

  // Enforce max bounds (e.g. 90 days max)
  const maxSpanMs = MAX_DAYS * 24 * 60 * 60 * 1000;
  if (validTo.getTime() - validFrom.getTime() > maxSpanMs) {
    validFrom.setTime(validTo.getTime() - maxSpanMs);
  }

  // Ensure from <= to
  if (validFrom.getTime() > validTo.getTime()) {
    validFrom.setTime(validTo.getTime() - 24 * 60 * 60 * 1000);
  }

  return {
    from: validFrom,
    to: validTo,
  };
}

function extractState(payload: unknown): "ON" | "OFF" | "UNKNOWN" {
  if (!payload || typeof payload !== "object") return "UNKNOWN";
  const p = payload as Record<string, unknown>;
  
  for (const key of ["state", "status", "valveOpen", "pumpOn", "running", "active", "open"]) {
    const val = p[key];
    if (typeof val === "boolean") {
      return val ? "ON" : "OFF";
    }
    if (typeof val === "string") {
      const upper = val.trim().toUpperCase();
      if (["ON", "OPEN", "RUNNING", "ACTIVE", "TRUE", "1", "YES"].includes(upper)) return "ON";
      if (["OFF", "CLOSED", "STOPPED", "INACTIVE", "FALSE", "0", "NO"].includes(upper)) return "OFF";
    }
  }
  return "UNKNOWN";
}

export async function generateFarmReportData(options: FarmReportOptions): Promise<FarmReportData | null> {
  const { farmId, deviceId } = options;
  if (!farmId) return null;

  const include: FarmReportInclude = options.include === "all" ? "all" : "telemetry";

  const farm = await prisma.farm.findUnique({
    where: { id: farmId },
    select: { id: true, name: true },
  });

  if (!farm) return null;

  const devices = await prisma.device.findMany({
    where: { farmId },
    select: { id: true, name: true, type: true },
  });

  const deviceMap = new Map(devices.map((d) => [d.id, d]));

  const selectedDeviceId = deviceId && deviceId !== "ALL" && deviceMap.has(deviceId) ? deviceId : null;
  const targetDeviceIds = selectedDeviceId ? [selectedDeviceId] : devices.map((d) => d.id);
  const selectedDevice = selectedDeviceId ? deviceMap.get(selectedDeviceId) ?? null : null;

  const { from, to } = parseDateRange(options.from, options.to);
  const maxTelemetryRows = options.maxTelemetryRows ?? DEFAULT_MAX_ROWS;
  const maxLogsRows = options.maxLogsRows ?? DEFAULT_MAX_ROWS;

  let onCount = 0;
  let offCount = 0;
  let onOffEvents: FarmReportEvent[] = [];
  let logs: FarmReportLogItem[] = [];
  let auditCount = 0;
  let statusCount = 0;

  if (include === "all") {
    const statusRecords = await prisma.deviceStatusRecord.findMany({
      where: {
        farmId,
        ...(selectedDeviceId ? { deviceId: selectedDeviceId } : { deviceId: { in: targetDeviceIds } }),
        receivedAt: { gte: from, lte: to },
      },
      orderBy: { receivedAt: "desc" },
      take: maxLogsRows,
    });
    statusCount = statusRecords.length;

    for (const record of statusRecords) {
      const dev = deviceMap.get(record.deviceId);
      const state = extractState(record.payload);
      if (state === "ON") onCount++;
      if (state === "OFF") offCount++;
      onOffEvents.push({
        timestamp: record.receivedAt.toISOString(),
        deviceId: record.deviceId,
        deviceName: dev?.name ?? "Unknown Device",
        deviceType: dev?.type ?? "UNKNOWN",
        state,
        source: "DEVICE_STATUS",
        summary: `Device reported state: ${state}`,
      });
    }

    const auditLogs = await prisma.auditLog.findMany({
      where: {
        farmId,
        ...(selectedDeviceId ? { deviceId: selectedDeviceId } : {}),
        createdAt: { gte: from, lte: to },
      },
      orderBy: { createdAt: "desc" },
      take: maxLogsRows,
    });
    auditCount = auditLogs.length;
    logs = auditLogs.map((log) => {
      const dev = log.deviceId ? deviceMap.get(log.deviceId) : null;
      return {
        timestamp: log.createdAt.toISOString(),
        source: log.source,
        action: log.action,
        toolName: log.toolName,
        deviceId: log.deviceId,
        deviceName: dev?.name ?? null,
        outcome: log.outcome,
        summary: log.summary,
        errorCode: log.errorCode,
        durationMs: log.durationMs,
      };
    });
  }

  const telemetryRecords = await prisma.telemetryRecord.findMany({
    where: {
      farmId,
      ...(selectedDeviceId ? { deviceId: selectedDeviceId } : { deviceId: { in: targetDeviceIds } }),
      receivedAt: { gte: from, lte: to },
    },
    orderBy: { receivedAt: "desc" },
    take: maxTelemetryRows,
  });

  const telemetry: FarmReportTelemetryRow[] = telemetryRecords.map((t) => {
    const dev = deviceMap.get(t.deviceId);
    return {
      timestamp: t.receivedAt.toISOString(),
      deviceId: t.deviceId,
      deviceName: dev?.name ?? "Unknown Device",
      deviceType: dev?.type ?? "UNKNOWN",
      payload: (t.payload as Record<string, unknown>) ?? {},
    };
  });

  return {
    filters: {
      farmId: farm.id,
      farmName: farm.name,
      deviceId: selectedDeviceId,
      deviceName: selectedDevice?.name ?? null,
      from: from.toISOString(),
      to: to.toISOString(),
      include,
    },
    summary: {
      totalRecords: statusCount + auditCount + telemetryRecords.length,
      onCount,
      offCount,
      telemetryCount: telemetryRecords.length,
      auditCount,
      deviceCount: targetDeviceIds.length,
    },
    onOffEvents,
    logs,
    telemetry,
  };
}
