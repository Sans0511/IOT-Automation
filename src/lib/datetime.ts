/**
 * India Standard Time helpers.
 *
 * The database, MQTT worker, and AI tools use UTC. The dashboard and Farm
 * Copilot are used in India, so every visible date/time is converted to IST and
 * kept in one simple format: `03 Dec 2026, 9:30 AM IST`.
 */

export const INDIA_TIME_ZONE = "Asia/Kolkata";

type DateInput = string | number | Date | null | undefined;

const dateFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: INDIA_TIME_ZONE,
  day: "2-digit",
  month: "short",
  year: "numeric",
});

const timeFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: INDIA_TIME_ZONE,
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

function parseDate(value: DateInput): Date | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function readPart(parts: Intl.DateTimeFormatPart[], type: string): string {
  return parts.find((part) => part.type === type)?.value ?? "";
}

function readTime(date: Date): {
  hour: string;
  minute: string;
  period: string;
} {
  const parts = timeFormat.formatToParts(date);

  return {
    hour: String(Number(readPart(parts, "hour"))),
    minute: readPart(parts, "minute"),
    period: readPart(parts, "dayPeriod").toUpperCase(),
  };
}

/** Formats an instant as `03 Dec 2026, 9:30 AM IST`. */
export function formatIndiaDateTime(value: DateInput): string {
  const date = parseDate(value);

  if (!date) {
    return "—";
  }

  const parts = dateFormat.formatToParts(date);
  const time = readTime(date);

  return `${readPart(parts, "day")} ${readPart(parts, "month")} ${readPart(
    parts,
    "year",
  )}, ${time.hour}:${time.minute} ${time.period} IST`;
}

/** Formats an instant as `03 Dec 2026` in IST. */
export function formatIndiaDate(value: DateInput): string {
  const date = parseDate(value);

  if (!date) {
    return "—";
  }

  const parts = dateFormat.formatToParts(date);

  return `${readPart(parts, "day")} ${readPart(parts, "month")} ${readPart(
    parts,
    "year",
  )}`;
}

/** Formats an instant as `9:30 AM IST`. */
export function formatIndiaTime(value: DateInput): string {
  const date = parseDate(value);

  if (!date) {
    return "—";
  }

  const time = readTime(date);
  return `${time.hour}:${time.minute} ${time.period} IST`;
}
