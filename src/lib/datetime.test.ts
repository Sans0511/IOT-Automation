import test from "node:test";
import assert from "node:assert/strict";
import {
  formatIndiaDate,
  formatIndiaDateTime,
  formatIndiaTime,
  INDIA_TIME_ZONE,
} from "./datetime";

test("uses Asia/Kolkata for India time", () => {
  assert.equal(INDIA_TIME_ZONE, "Asia/Kolkata");
});

test("formatIndiaDateTime converts UTC to IST", () => {
  assert.equal(
    formatIndiaDateTime("2026-12-03T04:00:00.000Z"),
    "03 Dec 2026, 9:30 AM IST",
  );
});

test("formatIndiaDate rolls over to the next IST day", () => {
  assert.equal(formatIndiaDate("2026-12-03T20:00:00.000Z"), "04 Dec 2026");
});

test("formatIndiaTime converts UTC to IST", () => {
  assert.equal(formatIndiaTime("2026-12-03T04:00:00.000Z"), "9:30 AM IST");
});

test("invalid dates render a dash", () => {
  assert.equal(formatIndiaDateTime("not-a-date"), "—");
  assert.equal(formatIndiaDate(null), "—");
  assert.equal(formatIndiaTime(undefined), "—");
});
