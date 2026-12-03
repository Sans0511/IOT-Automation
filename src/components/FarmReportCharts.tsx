"use client";

import {
  buildTelemetryLineSeries,
  buildOnOffBarSeries,
  buildLogsBarSeries,
  buildSummaryPieData,
} from "@/lib/farm-report-charts";
import type { FarmReportData } from "@/lib/farm-report";

export function FarmReportCharts({ report }: { report: FarmReportData | null }) {
  if (!report) {
    return (
      <div
        className="rounded-lg border border-slate-200 bg-white p-8 shadow-sm dark:border-slate-800 dark:bg-slate-900 text-center"
      >
        <p className="text-slate-400 dark:text-slate-500">Loading farm report…</p>
      </div>
    );
  }

  // Build chart series from the report payload (pure functions, no AI calls)
  const telemetrySeries = buildTelemetryLineSeries(report.telemetry, "moisture");
  const onOffSeries = buildOnOffBarSeries(report.onOffEvents);
  const logsSeries = buildLogsBarSeries(report.logs);
  const summarySeries = buildSummaryPieData(report.summary);

  // Helper: truncate long ISO timestamps for display
  const formatTimestamp = (ts: string) => ts.slice(0, 16).replace("T", " ");

  return (
    <div className="space-y-6">
      {/* Telemetry Line Series */}
      <div
        className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm dark-border-slate-800 dark:bg-slate-900"
      >
        <h3 className="text-sm font-medium text-slate-600 dark:text-slate-400 mb-3">
          Telemetry (Moisture/Temperature)
        </h3>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          {telemetrySeries.labels.length > 0 &&
          telemetrySeries.data.length > 0 ? (
            telemetrySeries.labels.map((label, i) => (
              <span key={label}>
                {formatTimestamp(label)}: {telemetrySeries.data[i]}%{" "}
              </span>
            ))
          ) : (
            "No telemetry data in this date range"
          )}
        </p>
      </div>

      {/* ON/OFF Bar Series */}
      <div
        className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm dark-border-slate-800 dark:bg-slate-900"
      >
        <h3 className="text-sm font-medium text-slate-600 dark:text-slate-400 mb-3">
          ON / OFF Status
        </h3>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          {onOffSeries.labels.length > 0 ? (
            onOffSeries.labels.map((label, i) => (
              <span key={label}>
                {label.toLowerCase()}: {onOffSeries.data[i]}{" "}
              </span>
            ))
          ) : (
            "No ON/OFF events in this date range"
          )}
        </p>
      </div>

      {/* Audit Logs Bar Series */}
      <div
        className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm dark-border-slate-800 dark:bg-slate-900"
      >
        <h3 className="text-sm font-medium text-slate-600 dark:text-slate-400 mb-3">
          Audit Outcomes
        </h3>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          {logsSeries.labels.length > 0 ? (
            logsSeries.labels.map((label, i) => (
              <span key={label}>
                {label}: {logsSeries.data[i]}{" "}
              </span>
            ))
          ) : (
            "No audit logs in this date range"
          )}
        </p>
      </div>

      {/* Summary Pie Data */}
      <div
        className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm dark-border-slate-800 dark:bg-slate-900"
      >
        <h3 className="text-sm font-medium text-slate-600 dark:text-slate-400 mb-3">
          Executive Summary
        </h3>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          {summarySeries.labels.length > 0 ? (
            summarySeries.labels.map((label, i) => (
              <span key={label}>
                {label}: {summarySeries.data[i]}{" "}
              </span>
            ))
          ) : (
            "No summary data available"
          )}
        </p>
      </div>
    </div>
  );
}
