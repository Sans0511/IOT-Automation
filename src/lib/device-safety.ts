import type { DeviceCommand } from "./device-control";
import {
  resolveDeviceRuntimeStatus,
  type DeviceMessageEnvelope,
  type DeviceRuntimeState,
} from "./telemetry";

export type SafetySeverity = "blocker" | "warning";

export type DeviceSafetyCode =
  | "DEVICE_OFFLINE"
  | "DEVICE_STALE"
  | "NO_LIVE_DATA"
  | "RAIN_ACTIVE"
  | "REDUNDANT_STATE";

export interface SafetyCondition {
  code: DeviceSafetyCode;
  severity: SafetySeverity;
  /** English message shown in the dashboard and sent to the model. */
  message: string;
  /** Tamil equivalent for Tamil-speaking users. */
  messageTa: string;
  observedAt: string | null;
}

export interface DeviceSafetyState {
  state: DeviceRuntimeState;
  active: boolean;
  stale: boolean;
  online: boolean;
  observedAt: string | null;
}

export interface RainSafetySnapshot {
  deviceId: string;
  deviceName: string;
  state: DeviceRuntimeState;
  observedAt: string | null;
}

export interface DeviceSafetyResult {
  allowed: boolean;
  requiresExplicitConfirmation: true;
  command: DeviceCommand;
  deviceId: string;
  deviceName: string;
  deviceType: string;
  currentState: DeviceSafetyState;
  rainDetected: boolean;
  rainDevices: RainSafetySnapshot[];
  blockers: SafetyCondition[];
  warnings: SafetyCondition[];
  checkedAt: string;
}

export interface RainDeviceInput {
  id: string;
  name: string;
  type: string;
  status?: DeviceMessageEnvelope | null;
  telemetry?: DeviceMessageEnvelope | null;
}

export interface DeviceSafetyInput {
  device: {
    id: string;
    name: string;
    type: string;
  };
  command: DeviceCommand;
  status?: DeviceMessageEnvelope | null;
  telemetry?: DeviceMessageEnvelope | null;
  rainDevices?: RainDeviceInput[];
  now?: number;
}

function isValveType(deviceType: string): boolean {
  return deviceType === "SOLENOID_VALVE" || deviceType === "VALVE";
}

function activeLabel(command: DeviceCommand, deviceType: string): string {
  if (isValveType(deviceType)) {
    return command === "ON" ? "open" : "closed";
  }

  return command === "ON" ? "running" : "stopped";
}

function activeLabelTa(command: DeviceCommand, deviceType: string): string {
  if (isValveType(deviceType)) {
    return command === "ON" ? "திறந்துள்ளது" : "மூடப்பட்டுள்ளது";
  }

  return command === "ON" ? "இயங்குகிறது" : "நிறுத்தப்பட்டுள்ளது";
}

function condition(
  code: DeviceSafetyCode,
  severity: SafetySeverity,
  message: string,
  messageTa: string,
  observedAt: string | null,
): SafetyCondition {
  return { code, severity, message, messageTa, observedAt };
}

/**
 * Evaluates whether a pump/valve command is safe to present for confirmation
 * and execution. Pure and deterministic so the dashboard, API, and AI tools
 * all reach the same decision.
 */
export function evaluateDeviceSafety({
  device,
  command,
  status,
  telemetry,
  rainDevices = [],
  now = Date.now(),
}: DeviceSafetyInput): DeviceSafetyResult {
  const runtime = resolveDeviceRuntimeStatus(
    device.type,
    status,
    telemetry,
    now,
  );
  const observedAt = status?.receivedAt ?? telemetry?.receivedAt ?? null;
  const blockers: SafetyCondition[] = [];
  const warnings: SafetyCondition[] = [];
  const activeRainDevices: RainSafetySnapshot[] = [];

  for (const rainDevice of rainDevices) {
    const rainRuntime = resolveDeviceRuntimeStatus(
      rainDevice.type,
      rainDevice.status,
      rainDevice.telemetry,
      now,
    );

    if (rainRuntime.state !== "RAINING") {
      continue;
    }

    activeRainDevices.push({
      deviceId: rainDevice.id,
      deviceName: rainDevice.name,
      state: rainRuntime.state,
      observedAt:
        rainDevice.status?.receivedAt ??
        rainDevice.telemetry?.receivedAt ??
        null,
    });
  }

  if (runtime.state === "OFFLINE") {
    blockers.push(
      condition(
        "DEVICE_OFFLINE",
        "blocker",
        `${device.name} is offline. It cannot be safely controlled until it reports online again.`,
        `${device.name} ஆஃப்லைனில் உள்ளது. மீண்டும் ஆன்லைனில் தெரிவிக்கும் வரை பாதுகாப்பாக கட்டுப்படுத்த முடியாது.`,
        observedAt,
      ),
    );
  } else if (runtime.state === "STALE") {
    warnings.push(
      condition(
        "DEVICE_STALE",
        "warning",
        `${device.name} has not reported recently. The command would use the last known state.`,
        `${device.name} சமீபத்தில் நிலையைத் தெரிவிக்கவில்லை. கட்டளை கடைசியாக அறியப்பட்ட நிலையைப் பயன்படுத்தும்.`,
        observedAt,
      ),
    );
  } else if (runtime.state === "NO DATA") {
    warnings.push(
      condition(
        "NO_LIVE_DATA",
        "warning",
        `${device.name} has no live status yet. Its current state is unknown.`,
        `${device.name} க்கு இன்னும் நேரடி நிலை இல்லை. தற்போதைய நிலை தெரியவில்லை.`,
        observedAt,
      ),
    );
  }

  if (command === "ON" && activeRainDevices.length > 0) {
    const rainNames = activeRainDevices.map((rain) => rain.deviceName).join(", ");

    blockers.push(
      condition(
        "RAIN_ACTIVE",
        "blocker",
        `Rain is active (${rainNames}). Turning on irrigation is blocked; turning it off is still allowed.`,
        `மழை பெய்கிறது (${rainNames}). நீர்ப்பாசனத்தை இயக்குவது தடுக்கப்பட்டுள்ளது; அணைப்பது அனுமதிக்கப்படும்.`,
        activeRainDevices[0]?.observedAt ?? null,
      ),
    );
  }

  const knownActuatorState =
    runtime.state === "RUNNING" ||
    runtime.state === "STOPPED" ||
    runtime.state === "OPEN" ||
    runtime.state === "CLOSED";
  const requestedActive = command === "ON";

  if (knownActuatorState && runtime.active === requestedActive) {
    const already =
      command === "ON"
        ? `${device.name} is already ${activeLabel(command, device.type)}. Turning it on again is redundant.`
        : `${device.name} is already ${activeLabel(command, device.type)}. Turning it off again is redundant.`;

    blockers.push(
      condition(
        "REDUNDANT_STATE",
        "blocker",
        already,
        `${device.name} ஏற்கனவே ${activeLabelTa(command, device.type)}. மீண்டும் அதே கட்டளை தேவையில்லை.`,
        observedAt,
      ),
    );
  }

  return {
    allowed: blockers.length === 0,
    requiresExplicitConfirmation: true,
    command,
    deviceId: device.id,
    deviceName: device.name,
    deviceType: device.type,
    currentState: {
      state: runtime.state,
      active: runtime.active,
      stale: runtime.stale,
      online: runtime.online,
      observedAt,
    },
    rainDetected: activeRainDevices.length > 0,
    rainDevices: activeRainDevices,
    blockers,
    warnings,
    checkedAt: new Date(now).toISOString(),
  };
}

/** First blocker, then first warning, suitable for a short error or audit summary. */
export function firstSafetyMessage(
  safety: Pick<DeviceSafetyResult, "blockers" | "warnings">,
): string | null {
  return safety.blockers[0]?.message ?? safety.warnings[0]?.message ?? null;
}

/**
 * Bounded, plain-data safety snapshot for audit logs. The full result is safe
 * to store, but this keeps only the fields operators need for traceability.
 */
export function buildSafetyAuditContext(safety: DeviceSafetyResult) {
  return {
    allowed: safety.allowed,
    checkedAt: safety.checkedAt,
    command: safety.command,
    currentState: safety.currentState,
    rainDetected: safety.rainDetected,
    rainDevices: safety.rainDevices,
    blockers: safety.blockers.map((item) => ({
      code: item.code,
      severity: item.severity,
      message: item.message,
      observedAt: item.observedAt,
    })),
    warnings: safety.warnings.map((item) => ({
      code: item.code,
      severity: item.severity,
      message: item.message,
      observedAt: item.observedAt,
    })),
  };
}
