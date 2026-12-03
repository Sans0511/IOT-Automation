/**
 * Small async helpers shared by the AI layer.
 *
 * These are intentionally dependency-free so they can be used from route
 * handlers, tools, and (later) background agents.
 */

/** Rejects when `promise` does not settle within `ms` milliseconds. */
export function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${ms}ms`));
    }, ms);

    timer.unref?.();

    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const MOISTURE_PAYLOAD_KEYS = [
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

const TEMPERATURE_PAYLOAD_KEYS = [
  "temperature",
  "temp",
  "airTemperature",
  "air_temperature",
  "temperatureC",
  "temperature_celsius",
];

const TRUE_STATE_VALUES = new Set([
  "ON",
  "OPEN",
  "RUNNING",
  "ACTIVE",
  "TRUE",
  "1",
  "YES",
  "RAINING",
  "RAIN",
]);

const FALSE_STATE_VALUES = new Set([
  "OFF",
  "CLOSED",
  "STOPPED",
  "INACTIVE",
  "FALSE",
  "0",
  "NO",
  "DRY",
  "CLEAR",
  "NO_RAIN",
  "NO RAIN",
]);

function toFiniteNumber(raw: unknown): number | null {
  const value =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && raw.trim() !== ""
        ? Number(raw)
        : Number.NaN;

  return Number.isFinite(value) ? value : null;
}

function metricKeyVariants(key: string): string[] {
  const trimmed = key.trim();

  if (trimmed.length === 0) {
    return [];
  }

  const snake = trimmed
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[\s-]+/g, "_")
    .toLowerCase();
  const camel = snake.replace(/_([a-z0-9])/g, (_, char: string) =>
    char.toUpperCase(),
  );

  return [...new Set([trimmed, snake, camel, trimmed.toLowerCase()])];
}

/** Reads the first finite number found under one of `keys`. */
export function readPayloadNumber(
  payload: Record<string, unknown>,
  keys: string[],
): number | null {
  for (const key of keys) {
    const value = toFiniteNumber(payload[key]);

    if (value !== null) {
      return value;
    }
  }

  return null;
}

/**
 * Reads and normalizes a telemetry metric from a stored payload.
 *
 * Moisture is clamped to 0-100 and rounded to a whole percentage; temperature
 * keeps one decimal. Any other metric key is returned with up to three decimals
 * so arbitrary device payloads can still be charted.
 */
export function readTelemetryMetricValue(
  payload: Record<string, unknown>,
  metric: "moisture" | "temperature" | string,
  metricKey?: string,
): number | null {
  const keys =
    metric === "moisture"
      ? MOISTURE_PAYLOAD_KEYS
      : metric === "temperature"
        ? TEMPERATURE_PAYLOAD_KEYS
        : metricKeyVariants(metricKey ?? metric);
  const value = readPayloadNumber(payload, keys);

  if (value === null) {
    return null;
  }

  if (metric === "moisture") {
    return Math.min(100, Math.max(0, Math.round(value)));
  }

  if (metric === "temperature") {
    return Math.round(value * 10) / 10;
  }

  return Math.round(value * 1_000) / 1_000;
}

/** Reads a boolean-ish flag from a payload without guessing unknown values. */
export function readBooleanState(
  payload: Record<string, unknown>,
  keys: string[],
): boolean | null {
  for (const key of keys) {
    const raw = payload[key];

    if (typeof raw === "boolean") {
      return raw;
    }

    if (typeof raw === "number") {
      if (raw === 1) {
        return true;
      }

      if (raw === 0) {
        return false;
      }
    }

    if (typeof raw === "string") {
      const normalized = raw.trim().toUpperCase();

      if (TRUE_STATE_VALUES.has(normalized)) {
        return true;
      }

      if (FALSE_STATE_VALUES.has(normalized)) {
        return false;
      }
    }
  }

  return null;
}

/** Reads the raw `state`/`status` text from a payload, uppercased. */
export function readStateText(
  payload: Record<string, unknown>,
): string | null {
  for (const key of ["state", "status"]) {
    const value = payload[key];

    if (typeof value === "string" && value.trim() !== "") {
      return value.trim().toUpperCase();
    }
  }

  return null;
}

/** Reads a rain flag from common rain-sensor payload shapes. */
export function readRainState(
  payload: Record<string, unknown>,
): boolean | null {
  const explicit = readBooleanState(payload, [
    "raining",
    "rain",
    "rainDetected",
    "rain_detected",
    "isRaining",
  ]);

  if (explicit !== null) {
    return explicit;
  }

  const state = readStateText(payload);

  if (state === "RAINING" || state === "RAIN") {
    return true;
  }

  if (
    state !== null &&
    ["DRY", "CLEAR", "NO_RAIN", "NO RAIN", "STOPPED", "OFF"].includes(state)
  ) {
    return false;
  }

  return null;
}

/** Reads an actuator ON/OPEN flag for a pump or valve payload. */
export function readActuatorState(
  payload: Record<string, unknown>,
  deviceType: string,
): boolean | null {
  const isValve = deviceType === "VALVE" || deviceType === "SOLENOID_VALVE";
  const explicit = readBooleanState(
    payload,
    isValve ? ["valveOpen", "open", "active"] : ["pumpOn", "running", "active"],
  );

  if (explicit !== null) {
    return explicit;
  }

  const state = readStateText(payload);

  if (state === null) {
    return null;
  }

  if (["RUNNING", "ON", "OPEN", "ACTIVE"].includes(state)) {
    return true;
  }

  if (["STOPPED", "OFF", "CLOSED", "INACTIVE"].includes(state)) {
    return false;
  }

  // OFFLINE/STALE means the actuator state is unknown, not necessarily OFF.
  return null;
}

/** Formats a chart value for hover labels, legends, and exports. */
export function formatChartValue(
  value: number,
  unit: string,
  kind: "numeric" | "state" | "count" = "numeric",
): string {
  if (!Number.isFinite(value)) {
    return "—";
  }

  if (kind === "count") {
    const rounded = Math.round(value);

    return unit ? `${rounded} ${unit}` : String(rounded);
  }

  if (kind === "state") {
    return value >= 1 ? "ON" : "OFF";
  }

  const digits =
    unit === "%" ? 0 : unit === "°C" ? 1 : Number.isInteger(value) ? 0 : 2;
  const rounded = Number(value.toFixed(digits));

  if (!unit) {
    return String(rounded);
  }

  return unit === "%" || unit === "°C"
    ? `${rounded}${unit}`
    : `${rounded} ${unit}`;
}
