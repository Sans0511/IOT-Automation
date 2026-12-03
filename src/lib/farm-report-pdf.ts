import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import type { FarmReportData } from "./farm-report";

interface JsPDFWithAutoTable extends jsPDF {
  lastAutoTable: { finalY: number };
}

export function generateFarmReportPdfBuffer(report: FarmReportData): Buffer {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" }) as JsPDFWithAutoTable;
  let currentY = 15;

  // Title
  doc.setFont("helvetica", "bold");
  doc.setFontSize(18);
  doc.text("IoT Farm Operation & Telemetry Report", 14, currentY);
  currentY += 8;

  // Subtitle / Filters
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.setTextColor(100);
  doc.text(`Farm: ${report.filters.farmName} (${report.filters.farmId})`, 14, currentY);
  currentY += 5;
  const deviceLabel = report.filters.deviceName ? `${report.filters.deviceName} (${report.filters.deviceId})` : "All Devices";
  doc.text(`Device Filter: ${deviceLabel}`, 14, currentY);
  currentY += 5;
  doc.text(`Window (UTC): ${report.filters.from.slice(0, 19)} to ${report.filters.to.slice(0, 19)}`, 14, currentY);
  currentY += 8;

  // Summary Box
  doc.setFont("helvetica", "bold");
  doc.setFontSize(12);
  doc.setTextColor(0);
  doc.text("Executive Summary", 14, currentY);
  currentY += 6;

  const summaryData = [
    ["Total Records", String(report.summary.totalRecords)],
    ["ON Events Count", String(report.summary.onCount)],
    ["OFF Events Count", String(report.summary.offCount)],
    ["Telemetry Records", String(report.summary.telemetryCount)],
    ["Audit Logs Count", String(report.summary.auditCount)],
    ["Devices Included", String(report.summary.deviceCount)],
  ];

  autoTable(doc, {
    startY: currentY,
    head: [["Metric", "Value"]],
    body: summaryData,
    theme: "grid",
    headStyles: { fillColor: [16, 185, 129] },
    margin: { left: 14, right: 14 },
    styles: { fontSize: 9, cellPadding: 3 },
  });

  currentY = doc.lastAutoTable.finalY + 10;

  if (report.filters.include !== "telemetry") {
    if (report.onOffEvents.length > 0) {
      if (currentY > 250) { doc.addPage(); currentY = 15; }
      doc.setFont("helvetica", "bold");
      doc.setFontSize(12);
      doc.text("ON / OFF Status Events", 14, currentY);
      currentY += 6;
      const eventRows = report.onOffEvents.slice(0, 50).map((e) => [
        e.timestamp.slice(0, 19).replace("T", " "), e.deviceName, e.state, e.source,
      ]);
      autoTable(doc, {
        startY: currentY, head: [["Timestamp (UTC)", "Device", "State", "Source"]], body: eventRows,
        theme: "striped", headStyles: { fillColor: [16, 185, 129] }, margin: { left: 14, right: 14 }, styles: { fontSize: 8, cellPadding: 2 },
      });
      currentY = doc.lastAutoTable.finalY + 10;
    }

    if (report.logs.length > 0) {
      if (currentY > 240) { doc.addPage(); currentY = 15; }
      doc.setFont("helvetica", "bold");
      doc.setFontSize(12);
      doc.text("Audit Logs & Commands", 14, currentY);
      currentY += 6;
      const logRows = report.logs.slice(0, 50).map((l) => [
        l.timestamp.slice(0, 19).replace("T", " "), l.source, l.action, l.outcome, l.deviceName ?? "-",
      ]);
      autoTable(doc, {
        startY: currentY, head: [["Timestamp (UTC)", "Source", "Action", "Outcome", "Device"]], body: logRows,
        theme: "striped", headStyles: { fillColor: [16, 185, 129] }, margin: { left: 14, right: 14 }, styles: { fontSize: 8, cellPadding: 2 },
      });
      currentY = doc.lastAutoTable.finalY + 10;
    }
  }

  if (report.telemetry.length > 0) {
    if (currentY > 240) { doc.addPage(); currentY = 15; }
    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.text("Telemetry Records", 14, currentY);
    currentY += 6;
    const tRows = report.telemetry.slice(0, 50).map((t) => [
      t.timestamp.slice(0, 19).replace("T", " "), t.deviceName, t.deviceType, JSON.stringify(t.payload).slice(0, 80),
    ]);
    autoTable(doc, {
      startY: currentY, head: [["Timestamp (UTC)", "Device", "Type", "Payload"]], body: tRows,
      theme: "striped", headStyles: { fillColor: [16, 185, 129] }, margin: { left: 14, right: 14 }, styles: { fontSize: 8, cellPadding: 2 },
    });
  }

  const pdfOutput = doc.output("arraybuffer");
  return Buffer.from(pdfOutput);
}
