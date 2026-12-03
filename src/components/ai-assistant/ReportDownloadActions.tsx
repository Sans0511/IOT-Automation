"use client";

import { fetchWithSessionRetry } from "@/lib/client-session";
import type { AssistantMessage, FarmReportDownloadOutput } from "./types";

const REPORT_EXPORTS = [
  {
    toolName: "exportFarmReportExcel",
    label: "Download Excel",
    fallbackFilename: "farm-report.xlsx",
  },
  {
    toolName: "exportFarmReportPdf",
    label: "Download PDF",
    fallbackFilename: "farm-report.pdf",
  },
] as const;

async function downloadReport(
  output: FarmReportDownloadOutput,
  fallbackFilename: string,
) {
  if (!output.downloadUrl) {
    return;
  }

  try {
    const url = new URL(output.downloadUrl, window.location.origin);
    if (!url.searchParams.get("farmId") && output.filters?.farmId) {
      url.searchParams.set("farmId", output.filters.farmId);
    }
    if (!url.searchParams.get("include") && output.filters?.include) {
      url.searchParams.set("include", output.filters.include);
    }

    const response = await fetchWithSessionRetry(url.toString(), {
      credentials: "same-origin",
    });
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      throw new Error(data?.error || "Download failed");
    }

    const objectUrl = URL.createObjectURL(await response.blob());
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = output.filename || fallbackFilename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(objectUrl);
  } catch (error) {
    console.error("Report download error:", error);
  }
}

export function ReportDownloadActions({ message }: { message: AssistantMessage }) {
  const actions = REPORT_EXPORTS.flatMap((config) => {
    const tool = message.tools.find(
      (item) => item.toolName === config.toolName && item.output,
    );
    return tool
      ? [{ ...config, key: tool.toolCallId, output: tool.output as FarmReportDownloadOutput }]
      : [];
  });

  if (actions.length === 0) {
    return null;
  }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      {actions.map(({ key, label, fallbackFilename, output }) =>
        output.error || !output.downloadUrl ? (
          <span key={key} className="text-xs text-red-600 dark:text-red-400">
            {output.error || "Report download unavailable."}
          </span>
        ) : (
          <button
            key={key}
            type="button"
            onClick={() => void downloadReport(output, fallbackFilename)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            {label}
          </button>
        ),
      )}
    </div>
  );
}
