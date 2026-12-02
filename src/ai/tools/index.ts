import { tool } from "ai";
import { z } from "zod";
import type { AuthenticatedUser } from "@/lib/api-auth";
import { createDeviceControlTools } from "./device-control";
import { getHistoricalSummary } from "./history";
import {
  getDevicesOverview,
  getLatestTelemetry,
  getRecentAlerts,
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
