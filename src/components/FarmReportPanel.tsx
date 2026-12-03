"use client";

import { useState, useEffect } from "react";
import type { PublishedFarm } from "@/lib/published-layout";
import type { FarmReportData } from "@/lib/farm-report";
import { FarmReportCharts } from "@/components/FarmReportCharts";

export function FarmReportPanel({ farm }: { farm: PublishedFarm | null }) {
  const farmId = farm?.id;
  const devices = farm?.devices ?? [];

  const [deviceId, setDeviceId] = useState<string>("ALL");
  const [fromDate, setFromDate] = useState<string>("");
  const [toDate, setToDate] = useState<string>("");
  const [reportData, setReportData] = useState<FarmReportData | null>(null);

  useEffect(() => {
    if (!farmId) {
      setReportData(null);
      return;
    }
    const params = new URLSearchParams();
    params.set("farmId", farmId!);
    if (deviceId && deviceId !== "ALL") {
      params.set("deviceId", deviceId);
    }
    if (fromDate) {
      params.set("from", new Date(fromDate).toISOString());
    }
    if (toDate) {
      const toDt = new Date(toDate);
      toDt.setUTCHours(23, 59, 59, 999);
      params.set("to", toDt.toISOString());
    }
    fetch(`/api/reports/farm?${params.toString()}`)
      .then((res) => res.json())
      .then((data) => setReportData(data))
      .catch(() => setReportData(null));
  }, [farmId, deviceId, fromDate, toDate]);

  if (!farmId) {
    return null;
  }

  function handleDownloadExcel() {
    const params = new URLSearchParams();
    params.set("farmId", farmId!);
    if (deviceId && deviceId !== "ALL") {
      params.set("deviceId", deviceId);
    }
    if (fromDate) {
      params.set("from", new Date(fromDate).toISOString());
    }
    if (toDate) {
      const toDt = new Date(toDate);
      toDt.setUTCHours(23, 59, 59, 999);
      params.set("to", toDt.toISOString());
    }
    params.set("format", "excel");

    const url = `/api/reports/farm?${params.toString()}`;
    window.open(url, "_blank");
  }

  function handleDownloadPdf() {
    const params = new URLSearchParams();
    params.set("farmId", farmId!);
    if (deviceId && deviceId !== "ALL") {
      params.set("deviceId", deviceId);
    }
    if (fromDate) {
      params.set("from", new Date(fromDate).toISOString());
    }
    if (toDate) {
      const toDt = new Date(toDate);
      toDt.setUTCHours(23, 59, 59, 999);
      params.set("to", toDt.toISOString());
    }
    params.set("format", "pdf");

    const url = `/api/reports/farm?${params.toString()}`;
    window.open(url, "_blank");
  }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <div className="mb-4">
        <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
          Farm Reports & Export
        </h2>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Filter telemetry, ON/OFF status events, and audit logs by date range and device, then download as an Excel (.xlsx) report.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <div>
          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
            Device Filter
          </label>
          <select
            value={deviceId}
            onChange={(e) => setDeviceId(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
          >
            <option value="ALL">All Devices ({devices.length})</option>
            {devices.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} ({d.type})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
            From Date
          </label>
          <input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
            To Date
          </label>
          <input
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
          />
        </div>
      </div>

      <FarmReportCharts report={reportData} />

      <div className="mt-5 flex flex-wrap items-center justify-end gap-3">
        <button
          type="button"
          onClick={handleDownloadPdf}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          Download PDF Report
        </button>
        <button
          type="button"
          onClick={handleDownloadExcel}
          className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-700"
        >
          Download Excel Report (.xlsx)
        </button>
      </div>
    </section>
  );
}
