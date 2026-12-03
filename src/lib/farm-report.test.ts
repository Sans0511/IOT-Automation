import test from "node:test";
import assert from "node:assert";
import { generateFarmReportData } from "./farm-report";

test("generateFarmReportData handles missing or invalid farmId safely", async () => {
  const result = await generateFarmReportData({ farmId: "" });
  assert.strictEqual(result, null);

  const invalid = await generateFarmReportData({ farmId: "000000000000000000000000" });
  assert.strictEqual(invalid, null);
});
