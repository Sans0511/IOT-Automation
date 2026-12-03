"use client";

import { useEffect, useState } from "react";
import {
  describeAdminFailure,
  describeNetworkFailure,
} from "@/lib/client-errors";
import {
  computeReconnectDelay,
  MAX_RECONNECT_ATTEMPTS,
} from "@/lib/client-request";
import { fetchWithSessionRetry } from "@/lib/client-session";
import { formatIndiaTime } from "@/lib/datetime";
import {
  parseDeviceMessageEnvelope,
  type DeviceMessageEnvelope,
} from "@/lib/telemetry";

interface FarmOption {
  id: string;
  name: string;
}

interface DeviceOption {
  id: string;
  name: string;
  type: string;
}

type ConnectionState = "idle" | "connecting" | "connected" | "reconnecting";

const FIELD_CLASS =
  "block w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 shadow-sm outline-none transition focus:border-emerald-500 focus:ring-4 focus:ring-emerald-500/10 dark:border-slate-700 dark:bg-slate-950 dark:text-white";

export function TelemetryMonitor() {
  const [farms, setFarms] = useState<FarmOption[]>([]);
  const [devices, setDevices] = useState<DeviceOption[]>([]);
  const [farmId, setFarmId] = useState("");
  const [deviceId, setDeviceId] = useState("");
  const [events, setEvents] = useState<DeviceMessageEnvelope[]>([]);
  const [connectionState, setConnectionState] =
    useState<ConnectionState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [isLoadingFarms, setIsLoadingFarms] = useState(true);
  const [isLoadingDevices, setIsLoadingDevices] = useState(false);
  const [retryKey, setRetryKey] = useState(0);

  useEffect(() => {
    let active = true;

    const loadFarms = async () => {
      setIsLoadingFarms(true);

      try {
        const response = await fetchWithSessionRetry(
          "/api/farms",
          { credentials: "same-origin" },
          10_000,
        );
        const data = (await response.json()) as {
          farms?: FarmOption[];
          error?: string;
        };

        if (!active) {
          return;
        }

        if (!response.ok) {
          const info = describeAdminFailure(response.status, data.error ?? null);
          setError(`${info.message} ${info.hint}`);
          return;
        }

        setError(null);
        const loadedFarms = data.farms ?? [];
        setFarms(loadedFarms);
        setFarmId((current) =>
          loadedFarms.some((farm) => farm.id === current)
            ? current
            : (loadedFarms[0]?.id ?? ""),
        );
      } catch (caught) {
        if (active) {
          const info = describeNetworkFailure(caught);
          setError(`${info.message} ${info.hint}`);
        }
      } finally {
        if (active) {
          setIsLoadingFarms(false);
        }
      }
    };

    void loadFarms();

    return () => {
      active = false;
    };
  }, [retryKey]);

  useEffect(() => {
    if (!farmId) {
      setDevices([]);
      setDeviceId("");
      setConnectionState("idle");
      return;
    }

    let active = true;

    const loadDevices = async () => {
      setIsLoadingDevices(true);

      try {
        const response = await fetchWithSessionRetry(
          `/api/devices?farmId=${encodeURIComponent(farmId)}`,
          { credentials: "same-origin" },
          10_000,
        );
        const data = (await response.json()) as {
          devices?: DeviceOption[];
          error?: string;
        };

        if (!active) {
          return;
        }

        if (!response.ok) {
          const info = describeAdminFailure(response.status, data.error ?? null);
          setError(`${info.message} ${info.hint}`);
          return;
        }

        setError(null);
        const loadedDevices = data.devices ?? [];
        setDevices(loadedDevices);
        setEvents([]);
        setDeviceId(loadedDevices[0]?.id ?? "");
        setConnectionState(loadedDevices.length > 0 ? "connecting" : "idle");
      } catch (caught) {
        if (active) {
          const info = describeNetworkFailure(caught);
          setError(`${info.message} ${info.hint}`);
        }
      } finally {
        if (active) {
          setIsLoadingDevices(false);
        }
      }
    };

    void loadDevices();

    return () => {
      active = false;
    };
  }, [farmId, retryKey]);

  useEffect(() => {
    if (!farmId || !deviceId) {
      return;
    }

    let disposed = false;
    let socket: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const connect = () => {
      if (disposed) {
        return;
      }

      const configuredUrl = process.env.NEXT_PUBLIC_WS_URL;
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const baseUrl = (
        configuredUrl ?? `${protocol}//${window.location.hostname}:3001`
      )
        .trim()
        .replace(/\/$/, "");

      setConnectionState(attempt === 0 ? "connecting" : "reconnecting");
      socket = new WebSocket(
        `${baseUrl}/ws?farmId=${encodeURIComponent(farmId)}&deviceId=${encodeURIComponent(deviceId)}`,
      );

      socket.onopen = () => {
        if (!disposed) {
          setError(null);
        }
      };

      socket.onerror = () => {
        if (!disposed) {
          setConnectionState("reconnecting");
        }
      };

      socket.onclose = () => {
        if (disposed) {
          return;
        }

        setConnectionState("reconnecting");

        if (attempt >= MAX_RECONNECT_ATTEMPTS) {
          const info = describeNetworkFailure();
          setError(
            `Live telemetry is offline. ${info.message} ${info.hint}`,
          );
          return;
        }

        const delay = computeReconnectDelay(attempt);
        attempt += 1;
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          connect();
        }, delay);
      };

      socket.onmessage = (event) => {
        if (disposed) {
          return;
        }

        try {
          const frame: unknown = JSON.parse(event.data as string);

          if (typeof frame !== "object" || frame === null) {
            return;
          }

          const candidate = frame as { type?: unknown; data?: unknown };

          if (candidate.type === "ready") {
            attempt = 0;
            setError(null);
            setConnectionState("connected");
            return;
          }

          if (
            candidate.type !== "telemetry" ||
            typeof candidate.data !== "object" ||
            candidate.data === null
          ) {
            return;
          }

          const envelope = parseDeviceMessageEnvelope(
            JSON.stringify(candidate.data),
          );

          if (envelope) {
            setEvents((current) => [envelope, ...current].slice(0, 20));
          }
        } catch {
          return;
        }
      };
    };

    connect();

    return () => {
      disposed = true;

      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
      }

      socket?.close();
    };
  }, [farmId, deviceId, retryKey]);

  function handleFarmChange(nextFarmId: string) {
    setFarmId(nextFarmId);
    setDevices([]);
    setDeviceId("");
    setEvents([]);
    setError(null);
    setConnectionState("idle");
  }

  function handleDeviceChange(nextDeviceId: string) {
    setDeviceId(nextDeviceId);
    setEvents([]);
    setError(null);
    setConnectionState(nextDeviceId ? "connecting" : "idle");
  }

  const latestEvent = events[0] ?? null;
  const visibleConnectionState =
    farmId && deviceId ? connectionState : "idle";

  return (
    <section className="w-full max-w-5xl rounded-2xl border border-slate-200 bg-white p-6 shadow-xl shadow-slate-200/50 dark:border-slate-800 dark:bg-slate-900 dark:shadow-none sm:p-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-white">
            Live telemetry
          </h2>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Messages flow from MQTT through Redis Pub/Sub and WebSocket into this page.
          </p>
        </div>

        <span
          className={`rounded-full px-3 py-1 text-xs font-medium ${
            visibleConnectionState === "connected"
              ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"
              : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
          }`}
        >
          {visibleConnectionState}
        </span>
      </div>

      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">
          Farm
          <select
            value={farmId}
            onChange={(event) => handleFarmChange(event.target.value)}
            disabled={isLoadingFarms || farms.length === 0}
            className={`${FIELD_CLASS} mt-2 disabled:cursor-not-allowed disabled:opacity-60`}
          >
            <option value="">
              {isLoadingFarms ? "Loading farms…" : "Select a farm"}
            </option>
            {farms.map((farm) => (
              <option key={farm.id} value={farm.id}>
                {farm.name}
              </option>
            ))}
          </select>
        </label>

        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">
          Device
          <select
            value={deviceId}
            onChange={(event) => handleDeviceChange(event.target.value)}
            className={`${FIELD_CLASS} mt-2 disabled:cursor-not-allowed disabled:opacity-60`}
            disabled={isLoadingDevices || devices.length === 0}
          >
            <option value="">
              {isLoadingDevices ? "Loading devices…" : "Select a device"}
            </option>
            {devices.map((device) => (
              <option key={device.id} value={device.id}>
                {device.name} ({device.type})
              </option>
            ))}
          </select>
        </label>
      </div>

      {error && (
        <div
          role="alert"
          className="mt-4 flex flex-wrap items-start justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300"
        >
          <span className="min-w-0 flex-1">{error}</span>
          <button
            type="button"
            onClick={() => setRetryKey((value) => value + 1)}
            className="shrink-0 rounded-md border border-red-300 bg-white px-2.5 py-1 text-xs font-semibold text-red-700 transition hover:bg-red-100 dark:border-red-800 dark:bg-red-950/60 dark:text-red-200 dark:hover:bg-red-900/60"
          >
            Retry
          </button>
        </div>
      )}

      <div className="mt-6 rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-950/50">
        <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
          Latest payload
        </p>
        <pre className="mt-2 overflow-x-auto text-sm text-slate-800 dark:text-slate-200">
          {latestEvent
            ? JSON.stringify(latestEvent.payload, null, 2)
            : "Waiting for telemetry..."}
        </pre>
      </div>

      <div className="mt-6">
        <h3 className="text-sm font-semibold text-slate-700 dark:text-slate-300">
          Recent events
        </h3>
        <div className="mt-3 space-y-2">
          {events.length === 0 ? (
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Publish to the telemetry topic to see events here.
            </p>
          ) : (
            events.map((event) => (
              <div
                key={`${event.receivedAt}-${event.topic}`}
                className="rounded-lg border border-slate-200 px-4 py-3 text-sm dark:border-slate-800"
              >
                <div className="flex items-center justify-between gap-4">
                  <span className="truncate font-mono text-xs text-slate-500 dark:text-slate-400">
                    {event.topic}
                  </span>
                  <span className="shrink-0 text-xs text-slate-400">
                    {formatIndiaTime(event.receivedAt)}
                  </span>
                </div>
                <pre className="mt-2 overflow-x-auto text-slate-800 dark:text-slate-200">
                  {JSON.stringify(event.payload)}
                </pre>
              </div>
            ))
          )}
        </div>
      </div>
    </section>
  );
}
