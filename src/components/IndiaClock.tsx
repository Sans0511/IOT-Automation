"use client";

import { useEffect, useState } from "react";
import { formatIndiaDateTime } from "@/lib/datetime";

/**
 * Small live clock for the dashboard sidebar.
 *
 * The first render is empty so server and client markup match; the real time
 * appears after mount and refreshes every 30 seconds.
 */
export function IndiaClock({ className = "" }: { className?: string }) {
  const [now, setNow] = useState<string | null>(null);

  useEffect(() => {
    const update = () => setNow(formatIndiaDateTime(new Date()));

    update();
    const timer = window.setInterval(update, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <div className={className}>
      <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
        India time
      </p>
      <p className="mt-0.5 text-sm font-medium text-slate-700 dark:text-slate-200">
        {now ?? "—"}
      </p>
    </div>
  );
}
