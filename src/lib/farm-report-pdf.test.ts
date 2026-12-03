/// <reference types="node" />

import assert from "node:assert/strict";
import { test } from "node:test";
import type { FarmReportData } from "./farm-report";
import { generateFarmReportPdfBuffer } from "./farm-report-pdf";

function buildReport(farmName: string): FarmReportData {
  return {
    filters: {
      farmId: "6afc823555b4ff51a7320c25",
      farmName,
      deviceId: null,
      deviceName: null,
      from: new Date().toISOString(),
      to: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      include: "telemetry",
    },
    summary: {
      totalRecords: 10,
      onCount: 3,
      offCount: 2,
      telemetryCount: 5,
      auditCount: 2,
      deviceCount: 1,
    },
    onOffEvents: [],
    logs: [],
    telemetry: [],
  };
}

test("generateFarmReportPdfBuffer produces a valid Buffer", () => {
  const pdfBuffer = generateFarmReportPdfBuffer(buildReport("Test Farm"));
  assert.ok(Buffer.isBuffer(pdfBuffer));
  assert.ok(pdfBuffer.length > 0);
});

test("generateFarmReportPdfBuffer produces a PDF document", () => {
  const pdfBuffer = generateFarmReportPdfBuffer(buildReport("Harvest Valley Farm"));
  assert.ok(Buffer.isBuffer(pdfBuffer));
  assert.equal(pdfBuffer.subarray(0, 5).toString(), "%PDF-");
  assert.ok(pdfBuffer.length > 60);
});
