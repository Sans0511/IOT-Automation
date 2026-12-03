"use client";

import { formatIndiaDateTime } from "@/lib/datetime";
import type { SafetyConditionView, SafetyNotice } from "./types";

const TONE_CLASS: Record<
  SafetyNotice["tone"],
  { container: string; title: string; detail: string }
> = {
  blocked: {
    container:
      "border-red-200 bg-red-50/80 dark:border-red-900/60 dark:bg-red-950/30",
    title: "text-red-800 dark:text-red-200",
    detail: "text-red-700 dark:text-red-300",
  },
  error: {
    container:
      "border-red-200 bg-red-50/80 dark:border-red-900/60 dark:bg-red-950/30",
    title: "text-red-800 dark:text-red-200",
    detail: "text-red-700 dark:text-red-300",
  },
  warning: {
    container:
      "border-amber-200 bg-amber-50/80 dark:border-amber-900/60 dark:bg-amber-950/30",
    title: "text-amber-900 dark:text-amber-200",
    detail: "text-amber-800 dark:text-amber-300",
  },
  success: {
    container:
      "border-emerald-200 bg-emerald-50/80 dark:border-emerald-900/60 dark:bg-emerald-950/30",
    title: "text-emerald-800 dark:text-emerald-200",
    detail: "text-emerald-700 dark:text-emerald-300",
  },
};

function ConditionList({
  conditions,
}: {
  conditions: SafetyConditionView[];
}) {
  if (conditions.length === 0) {
    return null;
  }

  return (
    <ul className="mt-2 space-y-1.5">
      {conditions.map((condition) => (
        <li
          key={`${condition.code}:${condition.message}`}
          className="rounded-md bg-white/60 px-2 py-1.5 dark:bg-slate-950/40"
        >
          <p className="text-[11px] font-medium text-slate-800 dark:text-slate-100">
            {condition.message}
          </p>
          {condition.messageTa ? (
            <p className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-300">
              {condition.messageTa}
            </p>
          ) : null}
          {condition.observedAt ? (
            <p className="mt-0.5 text-[10px] text-slate-400 dark:text-slate-500">
              Observed {formatIndiaDateTime(condition.observedAt)}
            </p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export function SafetyNoticeCard({ notice }: { notice: SafetyNotice }) {
  const classes = TONE_CLASS[notice.tone];

  return (
    <div className={`rounded-xl border p-3 ${classes.container}`}>
      <p className={`text-xs font-semibold ${classes.title}`}>
        {notice.title}
      </p>
      {notice.detail ? (
        <p className={`mt-1 text-[11px] ${classes.detail}`}>{notice.detail}</p>
      ) : null}
      <ConditionList conditions={notice.conditions} />
    </div>
  );
}
