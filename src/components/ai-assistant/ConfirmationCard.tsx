"use client";

import { useEffect, useState } from "react";
import type { ConfirmationState, PendingConfirmation } from "./types";

function capitalize(value: string): string {
  return value.length > 0 ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}

function formatRemaining(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

export function ConfirmationCard({
  confirmation,
  state,
  disabled,
  onConfirm,
  onCancel,
}: {
  confirmation: PendingConfirmation;
  state: ConfirmationState | undefined;
  disabled: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const expiresAt = confirmation.expiresAt
    ? Date.parse(confirmation.expiresAt)
    : Number.NaN;
  const hasExpiry = Number.isFinite(expiresAt);
  const remainingSeconds = hasExpiry
    ? Math.max(0, Math.ceil((expiresAt - now) / 1000))
    : null;
  const expired = state === undefined && remainingSeconds === 0;
  const active = state === undefined && !expired;

  useEffect(() => {
    if (state || !hasExpiry || expiresAt <= Date.now()) {
      return;
    }

    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [state, hasExpiry, expiresAt]);

  const badgeClass =
    state === "confirmed"
      ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
      : expired
        ? "bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
        : "bg-slate-900/5 text-slate-600 dark:bg-slate-100/10 dark:text-slate-300";

  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 dark:border-amber-900/60 dark:bg-amber-950/20">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-amber-700 dark:text-amber-300">
          Device command
        </span>
        <span
          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${badgeClass}`}
        >
          {state === "confirmed"
            ? "Confirmed"
            : state === "cancelled"
              ? "Cancelled"
              : expired
                ? "Expired"
                : remainingSeconds !== null
                  ? `Expires in ${formatRemaining(remainingSeconds)}`
                  : "Awaiting confirmation"}
        </span>
      </div>

      <p className="mt-2 text-sm font-semibold text-slate-900 dark:text-white">
        {capitalize(confirmation.requestedLabel)} {confirmation.deviceName}
      </p>
      <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300">
        {confirmation.farmName}
        {confirmation.currentState
          ? ` · Current state: ${confirmation.currentState}`
          : ""}
      </p>

      {confirmation.cacheDegraded ? (
        <p className="mt-2 rounded-md bg-amber-100/70 px-2 py-1 text-[11px] text-amber-800 dark:bg-amber-950/50 dark:text-amber-200">
          Live status cache was unavailable when this command was prepared.
        </p>
      ) : null}

      {state === "confirmed" ? (
        <p className="mt-2 text-xs text-emerald-700 dark:text-emerald-300">
          Confirmation sent. The assistant is executing this command now.
        </p>
      ) : state === "cancelled" ? (
        <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
          Cancelled. Nothing was executed.
        </p>
      ) : expired ? (
        <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">
          This confirmation expired. Ask the assistant to prepare the command
          again.
        </p>
      ) : (
        <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
          Nothing has been executed yet. Confirming sends a new request with
          this single-use token.
        </p>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={disabled || !active}
          onClick={onConfirm}
          className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {disabled && state === "confirmed"
            ? "Executing..."
            : "Confirm & Execute"}
        </button>
        <button
          type="button"
          disabled={!active}
          onClick={onCancel}
          className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-amber-900 transition hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-amber-800 dark:bg-slate-900 dark:text-amber-200 dark:hover:bg-amber-950/40"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
