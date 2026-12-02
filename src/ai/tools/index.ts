import { tool } from "ai";
import { z } from "zod";
import type { AuthenticatedUser } from "@/lib/api-auth";
import { createDeviceControlTools } from "./device-control";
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
        "Return the latest cached status and telemetry snapshot for accessible devices, including soil moisture percentage when available. Use this for questions about current readings or sensor values. Only the latest snapshot exists; this tool cannot return historical telemetry or trends.",
      inputSchema: z.object({
        farmId: farmIdSchema,
        deviceId: deviceIdSchema,
      }),
      execute: async ({ farmId, deviceId }) =>
        getLatestTelemetry(user, { farmId, deviceId }),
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
}: {
  user: AuthenticatedUser;
  requestId: string;
}) {
  return {
    ...createIoTReadTools(user),
    ...createDeviceControlTools({ user, requestId }),
  };
}

export type IoTTools = ReturnType<typeof createIoTTools>;
