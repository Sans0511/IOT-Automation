import * as XLSX from "xlsx";
import type { FarmReportData } from "./farm-report";

interface UnifiedReportRow {
  sortMs: number;
  dateTime: string;
  title: string;
  category: "ON/OFF Event" | "Audit Log" | "Telemetry";
  status: string;
  source: string;
  details: string;
}

function toTimestampMs(iso: string): number {
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function toNonEmptyString(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  const s = String(v).trim();
  return s.length > 0 ? s : undefined;
}

function extractTelemetryStatus(payload: Record<string, unknown>): string {
  const priorityKeys = [
    "status",
    "state",
    "moisture",
    "soilMoisture",
    "temperature",
    "temp",
    "humidity",
    "reading",
  ];
  for (const key of priorityKeys) {
    const val = toNonEmptyString(payload[key]);
    if (val !== undefined) {
      return `${key}: ${val}`;
    }
  }
  const firstKey = Object.keys(payload)[0];
  if (firstKey !== undefined) {
    const firstVal = toNonEmptyString(payload[firstKey]);
    if (firstVal !== undefined) {
      return `${firstKey}: ${firstVal}`;
    }
  }
  return "RECORDED";
}

function formatTelemetryDetails(payload: Record<string, unknown>): string {
  const keyOrder = [
    "status",
    "state",
    "moisture",
    "soilMoisture",
    "temperature",
    "temp",
    "humidity",
    "reading",
  ];
  const pairs: string[] = [];

  for (const key of keyOrder) {
    const val = toNonEmptyString(payload[key]);
    if (val !== undefined) {
      pairs.push(`${key}: ${val}`);
    }
  }

  let count = 0;
  for (const k of Object.keys(payload)) {
    if (count >= 3) break;
    if (!keyOrder.includes(k)) {
      const val = toNonEmptyString(payload[k]);
      if (val !== undefined) {
        pairs.push(`${k}: ${val}`);
        count++;
      }
    }
  }

  return pairs.join(" | ");
}

export function generateFarmReportExcelBuffer(report: FarmReportData): Buffer {
  const wb = XLSX.utils.book_new();
  const unifiedRows: UnifiedReportRow[] = [];

  // ON/OFF Events
  const eventRows = report.onOffEvents.map((e) => {
    const title = `${e.deviceName} (${e.deviceType})`;
    const status = e.state;
    const details = e.summary;
    unifiedRows.push({
      sortMs: toTimestampMs(e.timestamp),
      dateTime: e.timestamp,
      title,
      category: "ON/OFF Event",
      status,
      source: e.source,
      details,
    });
    return {
      "Date & Time": e.timestamp,
      Title: title,
      "Device Name": e.deviceName,
      "Device Type": e.deviceType,
      "Device ID": e.deviceId,
      Status: status,
      Source: e.source,
      Details: details,
    };
  });

  // Audit Logs
  const logRows = report.logs.map((l) => {
    const title = l.summary && l.summary.trim() ? l.summary : l.action;
    const status = l.outcome || "LOGGED";
    const detailsParts = [
      l.deviceName ? `Device: ${l.deviceName}` : "",
      l.toolName ? `Tool: ${l.toolName}` : "",
      l.errorCode ? `Error: ${l.errorCode}` : "",
      typeof l.durationMs === "number" ? `${l.durationMs}ms` : "",
    ].filter(Boolean);
    const details = detailsParts.join(" | ") || l.action;

    unifiedRows.push({
      sortMs: toTimestampMs(l.timestamp),
      dateTime: l.timestamp,
      title,
      category: "Audit Log",
      status,
      source: l.source,
      details,
    });

    return {
      "Date & Time": l.timestamp,
      Title: title,
      Source: l.source,
      Action: l.action,
      Tool: l.toolName ?? "",
      "Device Name": l.deviceName ?? "",
      Status: status,
      Details: details,
      "Error Code": l.errorCode ?? "",
      "Duration (ms)": l.durationMs ?? "",
    };
  });

  // Telemetry
  const telemetryRows = report.telemetry.map((t) => {
    const payloadObj = asRecord(t.payload) ?? {};
    const title = `${t.deviceName} (${t.deviceType})`;
    const status = extractTelemetryStatus(payloadObj);
    const details = formatTelemetryDetails(payloadObj);

    unifiedRows.push({
      sortMs: toTimestampMs(t.timestamp),
      dateTime: t.timestamp,
      title,
      category: "Telemetry",
      status,
      source: t.deviceType,
      details,
    });

    return {
      "Date & Time": t.timestamp,
      Title: title,
      "Device Name": t.deviceName,
      "Device Type": t.deviceType,
      "Device ID": t.deviceId,
      Status: status,
      Details: details,
    };
  });

  // Sort descending by sortMs (most recent first)
  unifiedRows.sort((a, b) => b.sortMs - a.sortMs);

  // Map to All_Records sheet format
  const allRecordRows = unifiedRows.map((r) => ({
    "Date & Time": r.dateTime,
    Title: r.title,
    Category: r.category,
    Status: r.status,
    Source: r.source,
    Details: r.details,
  }));

  const telemetryOnly = report.filters.include === "telemetry";
  const wsAllRecords: any = XLSX.utils.json_to_sheet(
    allRecordRows.length > 0 ? allRecordRows : [{ Note: "No records found in this date range." }]
  );
  XLSX.utils.book_append_sheet(wb, wsAllRecords, telemetryOnly ? "Telemetry" : "All_Records");

  if (!telemetryOnly) {
    const eventWsRows = eventRows.length > 0 ? eventRows : [{ Note: "No ON/OFF events found in this date range." }];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(eventWsRows), "ON_OFF_Events");
    const logWsRows = logRows.length > 0 ? logRows : [{ Note: "No audit logs found in this date range." }];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(logWsRows), "Audit_Logs");
    const telemetryWsRows = telemetryRows.length > 0 ? telemetryRows : [{ Note: "No telemetry records found in this date range." }];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(telemetryWsRows), "Telemetry");
  }

  // Write buffer and return
  const excelBuffer = XLSX.write(wb, { bookType: "xlsx", type: "buffer" });
  return excelBuffer;
}