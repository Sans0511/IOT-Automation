import type {
  FarmReportTelemetryRow,
  FarmReportEvent,
  FarmReportLogItem,
} from "./farm-report";

/**
 * Extract a numeric moisture reading from a telemetry payload.
 * Uses the same key lookup pattern as device-history.ts.
 */
function readMoisture(payload: Record<string, unknown>): number | null {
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

  for (const key of MOISTURE_KEYS) {
    const raw = payload[key];
    if (typeof raw === "number") {
      if (Number.isFinite(raw)) {
        return Math.min(100, Math.max(0, raw));
      }
    }
    if (typeof raw === "string" && raw.trim() !== "") {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) {
        return Math.min(100, Math.max(0, parsed));
      }
    }
  }
  return null;
}

/**
 * Extract a numeric temperature reading from a telemetry payload.
 * Uses the same key lookup pattern as device-history.ts.
 */
function readTemperature(payload: Record<string, unknown>): number | null {
  const TEMPERATURE_KEYS = [
    "temperature",
    "temp",
    "airTemperature",
    "air_temperature",
    "temperatureC",
    "temperature_celsius",
  ];

  for (const key of TEMPERATURE_KEYS) {
    const raw = payload[key];
    if (typeof raw === "number") {
      if (Number.isFinite(raw)) {
        return raw;
      }
    }
    if (typeof raw === "string" && raw.trim() !== "") {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }
  return null;
}

/**
 * Build a Line series data points from telemetry records.
 *
 * Each point is { x: timestamp string (UTC), y: numeric value }.
 * If the metric cannot be extracted from a payload, that point is skipped.
 *
 * @param telemetry - Array of telemetry rows from farm-report
 * @param metric - Optional metric to extract: "moisture" or "temperature".
 *               Defaults to attempting moisture then temperature.
 * @returns { { labels: string[], data: number[] } } - Chart.js compatible series data.
 *        Returns empty arrays if telemetry is empty or no values could be extracted.
 */
export function buildTelemetryLineSeries(
  telemetry: FarmReportTelemetryRow[],
  metric?: "moisture" | "temperature"
): { labels: string[]; data: number[] } {
  if (!telemetry || telemetry.length === 0) {
    return { labels: [], data: [] };
  }

  const labels: string[] = [];
  const data: number[] = [];

  for (const record of telemetry) {
    const payload = record.payload as Record<string, unknown>;
    let value: number | null = null;

    if (metric === "moisture") {
      value = readMoisture(payload);
    } else if (metric === "temperature") {
      value = readTemperature(payload);
    } else {
      // Try moisture first, then temperature
      value = readMoisture(payload);
      if (value === null) {
        value = readTemperature(payload);
      }
    }

    if (value !== null) {
      // Use the ISO date string as the label; you can format as needed
      labels.push(record.timestamp);
      data.push(value);
    }
  }

  return { labels, data };
}

/**
 * Build a Bar series data from ON/OFF events.
 *
 * Returns counts of ON and OFF states across the selected devices and date range.
 *
 * @param onOffEvents - Array of ON/OFF events from farm-report
 * @returns { { labels: string[], data: number[] } } - Chart.js compatible bar series.
 *        Labels are ["ON", "OFF"], data are [onCount, offCount].
 *        Returns { labels: ["ON", "OFF"], data: [0, 0] } if onOffEvents is empty.
 */
export function buildOnOffBarSeries(
  onOffEvents: FarmReportEvent[]
): { labels: string[]; data: number[] } {
  let onCount = 0;
  let offCount = 0;

  for (const event of onOffEvents) {
    if (event.state === "ON") {
      onCount++;
    } else if (event.state === "OFF") {
      offCount++;
    }
  }

  return {
    labels: ["ON", "OFF"],
    data: [onCount, offCount],
  };
}

/**
 * Build a Bar series data from audit/log records grouped by outcome.
 *
 * Counts events by `outcome` field: "success", "failure", "error".
 *
 * @param logs - Array of audit log items from farm-report
 * @returns { { labels: string[], data: number[] } } - Chart.js compatible bar series.
 *        Labels are ["success", "failure", "error"], data are respective counts.
 *        Returns { labels: ["success", "failure", "error"], data: [0, 0, 0] } if logs is empty.
 */
export function buildLogsBarSeries(
  logs: FarmReportLogItem[]
): { labels: string[]; data: number[] } {
  let successCount = 0;
  let failureCount = 0;
  let errorCount = 0;

  for (const log of logs) {
    if (log.outcome === "success") {
      successCount++;
    } else if (log.outcome === "failure") {
      failureCount++;
    } else if (log.outcome === "error") {
      errorCount++;
    }
    // outcome could be other strings; we only count the three known ones.
  }

  return {
    labels: ["success", "failure", "error"],
    data: [successCount, failureCount, errorCount],
  };
}

/**
 * Build a simple summary pie-data from the report summary.
 *
 * Useful for high-level dashboards showing total/ON/OFF/telemetry counts.
 *
 * @param summary - The summary object from farm-report data
 * @returns { { labels: string[], data: number[] } } - Pie chart data.
 *        Labels: ["Total", "ON", "OFF", "Telemetry", "Audit"]
 *        Data: [totalRecords, onCount, offCount, telemetryCount, auditCount]
 *        Returns empty arrays if summary is undefined.
 */
export function buildSummaryPieData(
  summary?: {
    totalRecords: number;
    onCount: number;
    offCount: number;
    telemetryCount: number;
    auditCount: number;
    deviceCount: number;
  }
): { labels: string[]; data: number[] } {
  if (!summary) {
    return { labels: [], data: [] };
  }

  return {
    labels: ["Total", "ON", "OFF", "Telemetry", "Audit"],
    data: [
      summary.totalRecords,
      summary.onCount,
      summary.offCount,
      summary.telemetryCount,
      summary.auditCount,
    ],
  };
}
