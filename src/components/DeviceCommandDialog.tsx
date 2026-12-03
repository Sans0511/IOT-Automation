"use client";

import { useEffect } from "react";
import type { PendingDeviceCommand } from "@/lib/device-control";
import type { DeviceSafetyResult } from "@/lib/device-safety";

function SafetyConditions({
  title,
  conditions,
  tone,
}: {
  title: string;
  conditions: DeviceSafetyResult["blockers"];
  tone: "blocker" | "warning";
}) {
  if (conditions.length === 0) {
    return null;
  }

  const classes =
    tone === "blocker"
      ? "border-red-200 bg-red-50 text-red-800"
      : "border-amber-200 bg-amber-50 text-amber-900";

  return (
    <div className={`mt-3 rounded-lg border px-3 py-2 ${classes}`}>
      <p className="text-[10px] font-semibold uppercase tracking-[0.14em]">
        {title}
      </p>
      <ul className="mt-1 space-y-1">
        {conditions.map((condition) => (
          <li
            key={`${condition.code}:${condition.message}`}
            className="text-xs"
          >
            <p>{condition.message}</p>
            {condition.messageTa ? (
              <p className="text-[11px] opacity-80">{condition.messageTa}</p>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function DeviceCommandDialog({
  pending,
  safety,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  pending: PendingDeviceCommand | null;
  safety: DeviceSafetyResult | null;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  useEffect(() => {
    if (!pending) {
      return;
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) {
        onCancel();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pending, busy, onCancel]);

  if (!pending) {
    return null;
  }

  const blocked = Boolean(safety && !safety.allowed);
  const isValve =
    pending.device.type === "SOLENOID_VALVE" ||
    pending.device.type === "VALVE";
  const onLabel = isValve ? "open" : "turn ON";
  const offLabel = isValve ? "close" : "turn OFF";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-emerald-950/60 p-4"
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="device-command-title"
        className="w-full max-w-md rounded-2xl border border-emerald-200 bg-emerald-50 p-6 shadow-xl"
      >
        <h3
          id="device-command-title"
          className="text-lg font-semibold text-emerald-950"
        >
          Confirm manual control
        </h3>
        <p className="mt-3 text-sm text-emerald-800">
          {pending.command === "ON" ? onLabel : offLabel}{" "}
          <strong>{pending.device.name}</strong>?
        </p>
        <p className="mt-2 text-xs text-emerald-700">
          This publishes a command to the device MQTT topic.
        </p>
        {safety ? (
          <p className="mt-2 text-xs text-emerald-700">
            Current state: <strong>{safety.currentState.state}</strong>
            {safety.rainDetected ? " · Rain detected on this farm" : ""}
          </p>
        ) : null}

        {safety ? (
          <>
            <SafetyConditions
              title="Blocked by safety checks"
              conditions={safety.blockers}
              tone="blocker"
            />
            <SafetyConditions
              title="Safety warnings"
              conditions={safety.warnings}
              tone="warning"
            />
          </>
        ) : null}

        {blocked ? (
          <p className="mt-3 rounded-lg bg-red-100 px-3 py-2 text-xs text-red-800">
            This command is blocked. Adjust the device or conditions before
            trying again.
          </p>
        ) : null}

        {error ? (
          <p
            role="alert"
            className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300"
          >
            {error}
          </p>
        ) : null}

        <div className="mt-6 flex justify-end gap-3">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="rounded-lg border border-emerald-300 bg-white px-4 py-2 text-sm font-medium text-emerald-900 transition hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-60"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || blocked}
            onClick={onConfirm}
            className={`rounded-lg px-4 py-2 text-sm font-medium text-white transition disabled:cursor-not-allowed disabled:opacity-60 ${
              pending.command === "ON"
                  ? "bg-emerald-600 hover:bg-emerald-700"
                  : "bg-emerald-800 hover:bg-emerald-900"
            }`}
          >
            {blocked
              ? "Blocked by safety"
              : busy
                ? "Sending..."
                : pending.command === "ON"
                  ? "Confirm ON"
                  : "Confirm OFF"}
          </button>
        </div>
      </div>
    </div>
  );
}
