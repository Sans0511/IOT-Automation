import { tool } from "ai";
import { z } from "zod";
import type { AuthenticatedUser } from "@/lib/api-auth";
import { createDeviceControlTools } from "./device-control";
import { getHistoricalSummary } from "./history";
import {
  findAccessibleDevices,
  getDevicesOverview,
  getLatestTelemetry,
  getRecentAlerts,
  getTelemetryChart,
} from "./iot-data";

const objectIdSchema = z
  .string()
  .regex(/^[a-f\d]{24}$/i, "Must be a 24-character MongoDB ObjectId");

const farmIdSchema = objectIdSchema
  .optional()
  .describe(
    "Optional farm id to narrow the query. Omit to include every farm the user can access.",
  );

const deviceIdSchema = objectIdSchema
  .optional()
  .describe("Optional device id to narrow the query to a single device.");

const farmReportExportSchema = z.object({
  farmId: farmIdSchema,
  deviceId: deviceIdSchema,
  from: z.string().optional(),
  to: z.string().optional(),
  include: z
    .enum(["telemetry", "all"])
    .optional()
    .describe(
      "Report scope: 'telemetry' (default) exports only telemetry records; 'all' includes ON/OFF events and audit logs.",
    ),
});

const telemetryChartSchema = z.object({
  farmId: farmIdSchema,
  deviceId: deviceIdSchema,
  from: z
    .string()
    .optional()
    .describe(
      "ISO-8601 UTC start of the chart range. Defaults to 7 days before `to`.",
    ),
  to: z
    .string()
    .optional()
    .describe("ISO-8601 UTC end of the chart range. Defaults to now."),
  metric: z
    .enum([
      "moisture",
      "temperature",
      "pump_state",
      "valve_state",
      "rain_state",
      "rain_events",
      "custom",
    ])
    .optional()
    .describe(
      "What to plot: soil moisture (default), temperature, pump ON/OFF state, solenoid valve OPEN/CLOSED state, rain Raining/Dry state, rain event counts per period, or a custom numeric payload key.",
    ),
  metricKey: z
    .string()
    .optional()
    .describe(
      "Payload key to read when metric='custom' (for example 'humidity', 'ph', or 'ec').",
    ),
  chartType: z
    .enum(["line", "pie"])
    .optional()
    .describe(
      "Chart shape. Defaults to line; use pie for a distribution or breakdown such as ON/OFF counts or rain events per device.",
    ),
  bucket: z
    .enum(["raw", "hour", "day"])
    .optional()
    .describe(
      "Group numeric readings into IST hour/day buckets. Rain events default to day buckets (hour for ranges up to 2 days).",
    ),
  unit: z
    .string()
    .optional()
    .describe("Unit label for a custom metric, such as '%', '°C', or 'ppm'."),
});

type FarmReportExportFormat = "excel" | "pdf";

const FARM_REPORT_EXPORT_LABELS: Record<FarmReportExportFormat, string> = {
  excel: "Excel",
  pdf: "PDF",
};

async function buildFarmReportExport(
  user: AuthenticatedUser,
  input: z.infer<typeof farmReportExportSchema>,
  format: FarmReportExportFormat,
) {
  const { farmId, deviceId, from, to, include } = input;
  let resolvedFarmId = farmId;
  if (!resolvedFarmId) {
    const devices = await findAccessibleDevices(user, {});
    resolvedFarmId = devices[0]?.farmId;
  }

  const reportInclude = include === "all" ? "all" : "telemetry";
  const filters = {
    farmId: resolvedFarmId ?? "",
    deviceId: deviceId ?? null,
    from: from ?? null,
    to: to ?? null,
    include: reportInclude,
  };

  if (!resolvedFarmId) {
    return {
      error: "No accessible farm found for report export.",
      downloadUrl: "",
      filename: "",
      format,
      filters,
    };
  }

  const params = new URLSearchParams();
  params.set("format", format);
  params.set("farmId", resolvedFarmId);
  params.set("include", reportInclude);
  if (deviceId) params.set("deviceId", deviceId);
  if (from) params.set("from", from);
  if (to) params.set("to", to);

  const now = new Date();
  const stamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
    String(now.getHours()).padStart(2, "0"),
    String(now.getMinutes()).padStart(2, "0"),
  ].join("-");

  return {
    downloadUrl: `/api/reports/farm?${params.toString()}`,
    filename: `farm-report-${stamp}.${format === "excel" ? "xlsx" : "pdf"}`,
    format,
    filters,
  };
}

function createFarmReportExportTool(
  user: AuthenticatedUser,
  format: FarmReportExportFormat,
) {
  return tool({
    description: `Generate a downloadable ${FARM_REPORT_EXPORT_LABELS[format]} farm report. By default exports telemetry records only; pass include='all' to also include ON/OFF events and audit logs. Provide farmId when known; if omitted, the first accessible farm is used.`,
    inputSchema: farmReportExportSchema,
    execute: async (input) => buildFarmReportExport(user, input, format),
  });
}

/** Read-only tools are created per request so they inherit the caller's scope. */
export function createIoTReadTools(user: AuthenticatedUser) {
  return {
    getDevicesOverview: tool({
      description:
        "List the farms and devices the current user can access, including each device's type and latest runtime state (online, running, stopped, open, closed, stale, offline, no data). Use this first when the user asks which devices or farms exist, or what is currently on/off.",
      inputSchema: z.object({
        farmId: farmIdSchema,
      }),
      execute: async ({ farmId }) => getDevicesOverview(user, { farmId }),
    }),

    getLatestTelemetry: tool({
      description:
        "Return the latest cached status and telemetry snapshot for accessible devices, including soil moisture percentage when available. Use this for questions about current readings or sensor values. For trends, comparisons, rain events, or pump/valve runtime, call getHistoricalSummary instead.",
      inputSchema: z.object({
        farmId: farmIdSchema,
        deviceId: deviceIdSchema,
      }),
      execute: async ({ farmId, deviceId }) =>
        getLatestTelemetry(user, { farmId, deviceId }),
    }),

    getHistoricalSummary: tool({
      description:
        "Return bounded historical summaries for accessible devices: min/max/average moisture or temperature, rain events and duration, and pump/valve ON duration. Use this for trend or comparison questions such as 'How is moisture today compared to yesterday?' or 'How long did the pump run?'. Set comparePrevious=true when the user compares two periods. All windows are UTC. Raw history is summarized, not returned as an array.",
      inputSchema: z.object({
        farmId: farmIdSchema,
        deviceId: deviceIdSchema,
        preset: z
          .enum(["last_hours", "today", "last_days"])
          .optional()
          .describe(
            "Window type: last_hours (default 6), today (UTC calendar day), or last_days (default 7).",
          ),
        hours: z
          .number()
          .int()
          .min(1)
          .max(168)
          .optional()
          .describe("Hours to look back when preset is last_hours."),
        days: z
          .number()
          .int()
          .min(1)
          .max(30)
          .optional()
          .describe("Days to look back when preset is last_days."),
        metric: z
          .enum(["moisture", "temperature", "all"])
          .optional()
          .describe(
            "Numeric metric to summarize. Defaults to all (moisture and temperature).",
          ),
        comparePrevious: z
          .boolean()
          .optional()
          .describe(
            "Set true to include the immediately preceding window and compare averages, rain duration, and runtime.",
          ),
      }),
      execute: async (input) => getHistoricalSummary(user, input),
    }),

    getTelemetryChart: tool({
      description:
        "Return bounded, data-driven chart data for an inline chart card. Reads the requested metric first: numeric telemetry (moisture, temperature, or a custom payload key), stored pump/valve status, or rain-sensor state and rain event counts per period. Supports line (default) and pie charts. Use this whenever the user asks to see, plot, visualize, compare, or break down device data. Pass chartType='pie' for distributions and metric='rain_events' for rain occurrences per day/period. Do not paste the series into the reply.",
      inputSchema: telemetryChartSchema,
      execute: async (input) => getTelemetryChart(user, input),
    }),

    getRecentAlerts: tool({
      description:
        "Return alerts derived from cached device snapshots: offline devices, stale sensors, devices with no data, rain detection, and soil moisture below a threshold. Alerts are computed at request time; there is no stored alert history.",
      inputSchema: z.object({
        farmId: farmIdSchema,
        moistureThreshold: z
          .number()
          .int()
          .min(0)
          .max(100)
          .optional()
          .describe(
            "Soil moisture percentage below which a low-moisture alert is raised. Defaults to 30.",
          ),
      }),
      execute: async ({ farmId, moistureThreshold }) =>
        getRecentAlerts(user, { farmId, moistureThreshold }),
    }),

    exportFarmReportExcel: createFarmReportExportTool(user, "excel"),

    exportFarmReportPdf: createFarmReportExportTool(user, "pdf"),
  };
}

export type IoTReadTools = ReturnType<typeof createIoTReadTools>;

/**
 * All assistant tools for one chat request.
 *
 * Read tools are always available. Control tools are scoped to the caller and
 * the current request id so a single model turn cannot prepare and execute a
 * command on its own.
 */
export function createIoTTools({
  user,
  requestId,
  sessionId,
}: {
  user: AuthenticatedUser;
  requestId: string;
  sessionId?: string | null;
}) {
  return {
    ...createIoTReadTools(user),
    ...createDeviceControlTools({ user, requestId, sessionId }),
  };
}

export type IoTTools = ReturnType<typeof createIoTTools>;
