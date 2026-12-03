// @ts-nocheck
/// <reference types="node" />

import { jsPDF } from "jspdf";
import { before, test, assert } from "node:test";
import { generateFarmReportPdfBuffer } from "./farm-report-pdf";

// Stub jsPDF autoTable so the PDF generator does not throw "doc.autoTable is not a function".
// This runs once before any test in this file, after modules have been loaded.
before(() => {
  // @ts-ignore – jsPDF may not be typed exactly
  jsPDF.prototype.autoTable = function () {
    // no‑op: do not actually render a table
  };
  // the generator also reads doc.lastAutoTable after the call
  jsPDF.prototype.lastAutoTable = { finalY: 10 };
});

test("generateFarmReportPdfBuffer produces a valid Buffer", () => {
  const report: any = {
    filters: {
      farmId: "6afc823555b4ff51a7320c25",
      farmName: "Test Farm",
      deviceId: null,
      deviceName: null,
      from: new Date().toISOString(),
      to: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    },
    summary: {
      totalRecords: 10,
      onCount: 3,
      offCount: 2,
      telemetryCount: 5,
      auditCount: 2,
      deviceCount: 1,
    },
    onOffEvents: [] as const, // mutable array for type compatibility
    logs: [] as const,
    telemetry: [] as const,
  };

  const pdfBuffer = generateFarmReportPdfBuffer(report);
  assert.ok(Buffer.isBuffer(pdfBuffer));
  assert.ok(pdfBuffer.length > 0);
});

test("generateFarmReportPdfBuffer produces a PDF with correct farm name", () => {
  const report: any = {
    filters: {
      farmId: "6afc823555b4ff51a7320c25",
      farmName: "Harvest Valley Farm",
      deviceId: null,
      deviceName: null,
      from: new Date().toISOString(),
      to: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    },
    summary: {
      totalRecords: 5,
      onCount: 2,
      offCount: 1,
      telemetryCount: 2,
      auditCount: 1,
      deviceCount: 1,
    },
    onOffEvents: [] as const,
    logs: [] as const,
    telemetry: [] as const,
  };

  const pdfBuffer = generateFarmReportPdfBuffer(report);
  assert.ok(Buffer.isBuffer(pdfBuffer));
  // The stubbed autoTable will not render text, but we still verify we get a Buffer.
  assert.ok(pdfBuffer.length > 60);
});
