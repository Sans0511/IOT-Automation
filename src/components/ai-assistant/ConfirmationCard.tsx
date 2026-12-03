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
  const blockers = confirmation.safety?.blockers ?? [];
  const warnings = confirmation.safety?.warnings ?? [];
  const blocked = blockers.length > 0 || confirmation.safety?.allowed === false;
  const active = state === undefined && !expired && !blocked;

  useEffect(() => {
    if (state || !hasExpiry || expiresAt <= Date.now()) {
      return;
    }

    let timer: ReturnType<typeof setInterval> | null = null;
    const tick = () => {
      const current = Date.now();
      setNow(current);

      if (current >= expiresAt && timer) {
        clearInterval(timer);
        timer = null;
      }
    };

    timer = setInterval(tick, 1_000);

    return () => {
      if (timer) {
        clearInterval(timer);
      }
    };
  }, [state, hasExpiry, expiresAt]);

  const badgeClass =
    state === "confirmed"
      ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
      : expired || blocked
        ? "bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300"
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
                : blocked
                  ? "Blocked"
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

      {blockers.length > 0 ? (
        <div className="mt-2 rounded-md border border-red-200 bg-red-50/80 px-2 py-1.5 dark:border-red-900/60 dark:bg-red-950/30">
          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-red-700 dark:text-red-300">
            Blocked by safety checks
          </p>
          <ul className="mt-1 space-y-1">
            {blockers.map((blocker) => (
              <li
                key={`${blocker.code}:${blocker.message}`}
                className="text-[11px] text-red-800 dark:text-red-200"
              >
                <p>{blocker.message}</p>
                {blocker.messageTa ? (
                  <p className="text-red-700/80 dark:text-red-300/80">
                    {blocker.messageTa}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {warnings.length > 0 ? (
        <div className="mt-2 rounded-md border border-amber-200 bg-amber-100/60 px-2 py-1.5 dark:border-amber-900/60 dark:bg-amber-950/40">
          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-amber-800 dark:text-amber-200">
            Safety warnings
          </p>
          <ul className="mt-1 space-y-1">
            {warnings.map((warning) => (
              <li
                key={`${warning.code}:${warning.message}`}
                className="text-[11px] text-amber-900 dark:text-amber-100"
              >
                <p>{warning.message}</p>
                {warning.messageTa ? (
                  <p className="text-amber-800/80 dark:text-amber-200/80">
                    {warning.messageTa}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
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
      ) : blocked ? (
        <p className="mt-2 text-xs text-red-700 dark:text-red-300">
          This command cannot be confirmed while a safety blocker is active.
          Ask the assistant to check the device again.
        </p>
      ) : warnings.length > 0 ? (
        <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
          Review the safety warnings above. Nothing has been executed yet;
          confirming sends a new request with this single-use token.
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
            : blocked
              ? "Blocked"
              : "Confirm & Execute"}
        </button>
        <button
          type="button"
          disabled={Boolean(state)}
          onClick={onCancel}
          className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-amber-900 transition hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-amber-800 dark:bg-slate-900 dark:text-amber-200 dark:hover:bg-amber-950/40"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
