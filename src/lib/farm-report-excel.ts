import * as XLSX from "xlsx";
import type { FarmReportData } from "./farm-report";

export function generateFarmReportExcelBuffer(report: FarmReportData): Buffer {
  const wb = XLSX.utils.book_new();

  // 1. Summary Sheet
  const summaryRows = [
    { Metric: "Farm Name", Value: report.filters.farmName },
    { Metric: "Farm ID", Value: report.filters.farmId },
    { Metric: "Device Filter", Value: report.filters.deviceName ?? "All Devices" },
    { Metric: "From (UTC)", Value: report.filters.from },
    { Metric: "To (UTC)", Value: report.filters.to },
    { Metric: "Total Records", Value: report.summary.totalRecords },
    { Metric: "ON Events Count", Value: report.summary.onCount },
    { Metric: "OFF Events Count", Value: report.summary.offCount },
    { Metric: "Telemetry Records", Value: report.summary.telemetryCount },
    { Metric: "Audit Logs Count", Value: report.summary.auditCount },
    { Metric: "Devices Included", Value: report.summary.deviceCount },
  ];
  const wsSummary = XLSX.utils.json_to_sheet(summaryRows);
  XLSX.utils.book_append_sheet(wb, wsSummary, "Summary");

  // 2. ON/OFF Events Sheet
  const eventRows = report.onOffEvents.map((e) => ({
    Timestamp: e.timestamp,
    "Device Name": e.deviceName,
    "Device Type": e.deviceType,
    "Device ID": e.deviceId,
    State: e.state,
    Source: e.source,
    Summary: e.summary,
  }));
  const wsEvents = XLSX.utils.json_to_sheet(eventRows.length > 0 ? eventRows : [{ Note: "No ON/OFF events found in this date range." }]);
  XLSX.utils.book_append_sheet(wb, wsEvents, "ON_OFF_Events");

  // 3. Logs Sheet (Audit Logs)
  const logRows = report.logs.map((l) => ({
    Timestamp: l.timestamp,
    Source: l.source,
    Action: l.action,
    Tool: l.toolName ?? "",
    "Device Name": l.deviceName ?? "",
    Outcome: l.outcome,
    Summary: l.summary ?? "",
    "Error Code": l.errorCode ?? "",
    "Duration (ms)": l.durationMs ?? "",
  }));
  const wsLogs = XLSX.utils.json_to_sheet(logRows.length > 0 ? logRows : [{ Note: "No audit logs found in this date range." }]);
  XLSX.utils.book_append_sheet(wb, wsLogs, "Audit_Logs");

  // 4. Telemetry Sheet
  const telemetryRows = report.telemetry.map((t) => ({
    Timestamp: t.timestamp,
    "Device Name": t.deviceName,
    "Device Type": t.deviceType,
    "Device ID": t.deviceId,
    Payload: JSON.stringify(t.payload),
  }));
  const wsTelemetry = XLSX.utils.json_to_sheet(telemetryRows.length > 0 ? telemetryRows : [{ Note: "No telemetry records found in this date range." }]);
  XLSX.utils.book_append_sheet(wb, wsTelemetry, "Telemetry");

  // Write buffer
  const excelBuffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
  return Buffer.from(excelBuffer);
}
