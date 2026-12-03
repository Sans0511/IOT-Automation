import type {
  TelemetryChartBucket,
  TelemetryChartValueKind,
} from "@/ai/types";
import { formatChartValue } from "@/ai/utils";
import { isRecord } from "./utils";

export const SERIES_COLORS = [
  "#059669",
  "#2563eb",
  "#d97706",
  "#7c3aed",
  "#db2777",
  "#0891b2",
  "#ca8a04",
  "#dc2626",
];

export function seriesColor(index: number): string {
  return SERIES_COLORS[index % SERIES_COLORS.length];
}

export interface ChartPointModel {
  at: string;
  time: number;
  value: number;
  label: string;
}

export interface ChartSeriesModel {
  deviceId: string;
  deviceName: string;
  deviceType: string;
  farmId: string;
  farmName: string;
  points: ChartPointModel[];
}

export interface ChartSliceModel {
  label: string;
  value: number;
  display: string;
}

export interface ChartModel {
  generatedAt: string;
  metric: string;
  metricLabel: string;
  valueKind: TelemetryChartValueKind;
  chartType: "line" | "pie";
  bucket: TelemetryChartBucket;
  unit: string;
  filters: {
    farmId: string;
    farmName: string;
    deviceId: string | null;
    deviceName: string | null;
    from: string;
    to: string;
  };
  series: ChartSeriesModel[];
  slices: ChartSliceModel[];
  pointCount: number;
  truncated: boolean;
  note: string;
  error?: string;
}

const VALID_BUCKETS = new Set<TelemetryChartBucket>(["raw", "hour", "day"]);
const VALID_KINDS = new Set<TelemetryChartValueKind>([
  "numeric",
  "state",
  "count",
]);
const IST_TZ = "Asia/Kolkata";

function readString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function readFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function metricLabelFor(metric: string): string {
  switch (metric) {
    case "moisture":
      return "Soil moisture";
    case "temperature":
      return "Temperature";
    case "pump_state":
      return "Pump status";
    case "valve_state":
      return "Solenoid valve status";
    case "rain_state":
      return "Rain status";
    case "rain_events":
      return "Rain events";
    default:
      return metric
        .replace(/[_-]+/g, " ")
        .replace(/\b\w/g, (char) => char.toUpperCase());
  }
}

function defaultUnit(metric: string): string {
  if (metric === "moisture") {
    return "%";
  }

  if (metric === "temperature") {
    return "°C";
  }

  if (metric === "rain_events") {
    return "events";
  }

  return "";
}

function inferValueKind(metric: string): TelemetryChartValueKind {
  if (metric === "rain_events") {
    return "count";
  }

  if (metric.endsWith("_state")) {
    return "state";
  }

  return "numeric";
}

function deriveSlices(
  series: ChartSeriesModel[],
  valueKind: TelemetryChartValueKind,
  unit: string,
): ChartSliceModel[] {
  if (valueKind === "state") {
    const counts = new Map<string, number>();

    for (const item of series) {
      for (const point of item.points) {
        counts.set(point.label, (counts.get(point.label) ?? 0) + 1);
      }
    }

    return [...counts.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([label, value]) => ({
        label,
        value,
        display: `${value} change${value === 1 ? "" : "s"}`,
      }));
  }

  return series
    .map((item) => {
      if (item.points.length === 0) {
        return null;
      }

      const value =
        valueKind === "count"
          ? item.points.reduce((total, point) => total + point.value, 0)
          : item.points.reduce((total, point) => total + point.value, 0) /
            item.points.length;

      return {
        label: item.deviceName,
        value,
        display: formatChartValue(value, unit, valueKind),
      };
    })
    .filter((slice): slice is ChartSliceModel => slice !== null)
    .sort((left, right) => right.value - left.value);
}

/** Normalizes current and older chart payloads into one render model. */
export function normalizeChart(raw: unknown): ChartModel | null {
  if (
    !isRecord(raw) ||
    !isRecord(raw.filters) ||
    !Array.isArray(raw.series)
  ) {
    return null;
  }

  const metric = readString(raw.metric, "moisture");
  const valueKind = VALID_KINDS.has(raw.valueKind as TelemetryChartValueKind)
    ? (raw.valueKind as TelemetryChartValueKind)
    : inferValueKind(metric);
  const unit = readString(raw.unit, defaultUnit(metric));
  const metricLabel = readString(raw.metricLabel, metricLabelFor(metric));
  const chartType = raw.chartType === "pie" ? "pie" : "line";
  const bucket = VALID_BUCKETS.has(raw.bucket as TelemetryChartBucket)
    ? (raw.bucket as TelemetryChartBucket)
    : "raw";
  const filters = raw.filters;
  const from = readString(filters.from);
  const to = readString(filters.to);

  if (!from || !to) {
    return null;
  }

  const series = raw.series.flatMap((item): ChartSeriesModel[] => {
    if (!isRecord(item) || !Array.isArray(item.points)) {
      return [];
    }

    const points = item.points
      .flatMap((point): ChartPointModel[] => {
        if (!isRecord(point)) {
          return [];
        }

        const at = readString(point.at);
        const value = readFiniteNumber(point.value, Number.NaN);
        const time = Date.parse(at);

        if (!at || !Number.isFinite(value) || !Number.isFinite(time)) {
          return [];
        }

        const label =
          typeof point.label === "string" && point.label.trim() !== ""
            ? point.label
            : formatChartValue(value, unit, valueKind);

        return [{ at, time, value, label }];
      })
      .sort((left, right) => left.time - right.time);

    if (points.length === 0) {
      return [];
    }

    return [
      {
        deviceId: readString(item.deviceId),
        deviceName: readString(item.deviceName, "Device"),
        deviceType: readString(item.deviceType),
        farmId: readString(item.farmId),
        farmName: readString(item.farmName),
        points,
      },
    ];
  });

  const slices = Array.isArray(raw.slices)
    ? raw.slices.flatMap((slice): ChartSliceModel[] => {
        if (!isRecord(slice)) {
          return [];
        }

        const label = readString(slice.label);
        const value = readFiniteNumber(slice.value, Number.NaN);

        if (!label || !Number.isFinite(value)) {
          return [];
        }

        return [
          {
            label,
            value,
            display: readString(
              slice.display,
              formatChartValue(value, unit, valueKind),
            ),
          },
        ];
      })
    : [];
  const resolvedSlices =
    slices.length > 0 ? slices : deriveSlices(series, valueKind, unit);

  return {
    generatedAt: readString(raw.generatedAt, from),
    metric,
    metricLabel,
    valueKind,
    chartType,
    bucket,
    unit,
    filters: {
      farmId: readString(filters.farmId),
      farmName: readString(filters.farmName),
      deviceId: typeof filters.deviceId === "string" ? filters.deviceId : null,
      deviceName:
        typeof filters.deviceName === "string" ? filters.deviceName : null,
      from,
      to,
    },
    series,
    slices: resolvedSlices,
    pointCount: readFiniteNumber(
      raw.pointCount,
      series.reduce((total, item) => total + item.points.length, 0),
    ),
    truncated: raw.truncated === true,
    note: readString(raw.note),
    error: typeof raw.error === "string" ? raw.error : undefined,
  };
}

export function formatDateTime(
  iso: string,
  bucket: TelemetryChartBucket = "raw",
): string {
  const date = new Date(iso);

  if (Number.isNaN(date.getTime())) {
    return iso;
  }

  const options: Intl.DateTimeFormatOptions =
    bucket === "day"
      ? {
          timeZone: IST_TZ,
          day: "2-digit",
          month: "short",
          year: "numeric",
        }
      : {
          timeZone: IST_TZ,
          day: "2-digit",
          month: "short",
          hour: "numeric",
          minute: "2-digit",
        };

  return new Intl.DateTimeFormat("en-IN", options).format(date);
}

export function formatRange(model: ChartModel): string {
  return `${formatDateTime(model.filters.from, model.bucket)} – ${formatDateTime(
    model.filters.to,
    model.bucket,
  )}`;
}

export function stateLabelsFor(model: ChartModel): Map<number, string> {
  const labels = new Map<number, string>();

  for (const item of model.series) {
    for (const point of item.points) {
      if (!labels.has(point.value)) {
        labels.set(point.value, point.label);
      }
    }
  }

  const isValve = model.metric === "valve_state";
  const isRain = model.metric.startsWith("rain");

  if (!labels.has(0)) {
    labels.set(0, isRain ? "DRY" : isValve ? "CLOSED" : "OFF");
  }

  if (!labels.has(1)) {
    labels.set(1, isRain ? "RAINING" : isValve ? "OPEN" : "ON");
  }

  return labels;
}

export interface LinePointGeometry extends ChartPointModel {
  x: number;
  y: number;
}

export interface LineSeriesGeometry {
  series: ChartSeriesModel;
  color: string;
  path: string;
  points: LinePointGeometry[];
}

export interface LineGridLine {
  value: number;
  y: number;
  label: string;
}

export interface LineGeometry {
  width: number;
  height: number;
  pad: { top: number; right: number; bottom: number; left: number };
  innerWidth: number;
  innerHeight: number;
  min: number;
  max: number;
  start: number;
  end: number;
  grid: LineGridLine[];
  series: LineSeriesGeometry[];
  times: number[];
  xTicks: Array<{ x: number; label: string }>;
  xForTime: (time: number) => number;
}

export function buildLineGeometry(
  model: ChartModel,
  { width, height }: { width: number; height: number },
): LineGeometry {
  const pad = {
    top: 14,
    right: 16,
    bottom: 30,
    left: width < 500 ? 42 : 52,
  };
  const innerWidth = width - pad.left - pad.right;
  const innerHeight = height - pad.top - pad.bottom;
  const allPoints = model.series.flatMap((item) => item.points);
  const fallback: LineGeometry = {
    width,
    height,
    pad,
    innerWidth,
    innerHeight,
    min: 0,
    max: 1,
    start: 0,
    end: 1,
    grid: [],
    series: [],
    times: [],
    xTicks: [],
    xForTime: (time) => pad.left + (time > 0 ? innerWidth / 2 : 0),
  };

  if (allPoints.length === 0) {
    return fallback;
  }

  const values = allPoints.map((point) => point.value);
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const isState = model.valueKind === "state";
  const spread = rawMax - rawMin || Math.max(1, Math.abs(rawMax) * 0.1);
  const min = isState ? -0.08 : rawMin - spread * 0.12;
  const max = isState ? 1.08 : rawMax + spread * 0.12;
  const times = allPoints.map((point) => point.time);
  const start = Math.min(...times);
  const end = Math.max(...times) || start + 1;
  const xForTime = (time: number) =>
    end === start
      ? pad.left + innerWidth / 2
      : pad.left + ((time - start) / (end - start)) * innerWidth;
  const yForValue = (value: number) =>
    pad.top + (1 - (value - min) / (max - min)) * innerHeight;

  const gridValues = isState ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1];
  const stateLabels = stateLabelsFor(model);
  const grid = gridValues.map((ratio) => {
    const value = isState ? ratio : min + (max - min) * ratio;
    const label = isState
      ? (stateLabels.get(value) ?? (value === 0.5 ? "" : String(value)))
      : formatChartValue(value, model.unit, "numeric");

    return {
      value,
      y: isState
        ? yForValue(value)
        : pad.top + innerHeight * (1 - ratio),
      label,
    };
  });

  const series = model.series.map((item, index) => {
    const points = item.points.map((point) => ({
      ...point,
      x: xForTime(point.time),
      y: yForValue(point.value),
    }));
    const path = points
      .map((point, pointIndex) => {
        if (pointIndex === 0) {
          return `M ${point.x.toFixed(1)} ${point.y.toFixed(1)}`;
        }

        if (isState) {
          return ` H ${point.x.toFixed(1)} V ${point.y.toFixed(1)}`;
        }

        return ` L ${point.x.toFixed(1)} ${point.y.toFixed(1)}`;
      })
      .join("");

    return {
      series: item,
      color: seriesColor(index),
      path,
      points,
    };
  });

  const uniqueTimes = [...new Set(times)].sort((left, right) => left - right);
  const tickIndexes =
    uniqueTimes.length <= 3
      ? uniqueTimes.map((_, index) => index)
      : [0, Math.floor(uniqueTimes.length / 2), uniqueTimes.length - 1];
  const xTicks = [...new Set(tickIndexes)].map((index) => {
    const time = uniqueTimes[index];

    return {
      x: xForTime(time),
      label: formatDateTime(new Date(time).toISOString(), model.bucket),
    };
  });

  return {
    width,
    height,
    pad,
    innerWidth,
    innerHeight,
    min,
    max,
    start,
    end,
    grid,
    series,
    times: uniqueTimes,
    xTicks,
    xForTime,
  };
}

export interface PieSliceGeometry extends ChartSliceModel {
  color: string;
  percent: number;
  path: string;
}

export interface PieGeometry {
  width: number;
  height: number;
  radius: number;
  cx: number;
  cy: number;
  total: number;
  slices: PieSliceGeometry[];
}

function polar(
  cx: number,
  cy: number,
  radius: number,
  angle: number,
): { x: number; y: number } {
  return {
    x: cx + radius * Math.cos(angle),
    y: cy + radius * Math.sin(angle),
  };
}

function arcPath(
  cx: number,
  cy: number,
  radius: number,
  startAngle: number,
  endAngle: number,
): string {
  const start = polar(cx, cy, radius, startAngle);
  const end = polar(cx, cy, radius, endAngle);
  const largeArc = endAngle - startAngle > Math.PI ? 1 : 0;

  return `M ${cx} ${cy} L ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${radius} ${radius} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)} Z`;
}

export function buildPieGeometry(
  model: ChartModel,
  size: number,
): PieGeometry {
  const positive = model.slices.filter((slice) => slice.value > 0);
  const total = positive.reduce((sum, slice) => sum + slice.value, 0);
  const radius = size * 0.42;
  const cx = size / 2;
  const cy = size / 2;
  let angle = -Math.PI / 2;
  const slices = positive.map((slice, index) => {
    const portion = slice.value / total;
    const start = angle;
    const end = angle + portion * Math.PI * 2;
    angle = end;

    return {
      ...slice,
      color: seriesColor(index),
      percent: portion * 100,
      path:
        positive.length === 1 ? "" : arcPath(cx, cy, radius, start, end),
    };
  });

  return { width: size, height: size, radius, cx, cy, total, slices };
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function exportRows(model: ChartModel): Array<{
  time: string;
  series: string;
  value: string;
}> {
  if (model.chartType === "pie") {
    return model.slices.map((slice) => ({
      time: "—",
      series: slice.label,
      value: slice.display,
    }));
  }

  return model.series
    .flatMap((series) =>
      series.points.map((point) => ({
        time: formatDateTime(point.at, model.bucket),
        series: series.deviceName,
        value: point.label,
        sort: point.time,
      })),
    )
    .sort((left, right) => left.sort - right.sort)
    .map(({ time, series, value }) => ({ time, series, value }));
}

/** Builds a self-contained SVG with the chart, title, range, and data details. */
export function buildChartSvg(model: ChartModel): string {
  const width = 960;
  const marginX = 40;
  const chartHeight = 340;
  const headerHeight = 100;
  const chartTop = headerHeight;
  const tableTop = chartTop + chartHeight + 34;
  const rows = exportRows(model);
  const maxRows = 160;
  const visibleRows = rows.slice(0, maxRows);
  const rowHeight = 15;
  const height =
    tableTop + 26 + visibleRows.length * rowHeight + (rows.length > maxRows ? 18 : 0) + 24;
  const parts: string[] = [];

  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img">`,
    `<title>${escapeXml(model.metricLabel)} chart</title>`,
    `<rect width="${width}" height="${height}" fill="#ffffff"/>`,
    `<text x="${marginX}" y="32" font-family="Arial, sans-serif" font-size="20" font-weight="700" fill="#0f172a">${escapeXml(model.metricLabel)}</text>`,
    `<text x="${marginX}" y="54" font-family="Arial, sans-serif" font-size="12" fill="#64748b">${escapeXml(formatRange(model))} IST · ${escapeXml(model.bucket)} buckets</text>`,
    `<text x="${marginX}" y="74" font-family="Arial, sans-serif" font-size="11" fill="#475569">${escapeXml(model.note)}</text>`,
  );

  if (model.chartType === "pie") {
    const geometry = buildPieGeometry(model, chartHeight);
    const offsetX = marginX + (width - marginX * 2 - chartHeight) / 2;

    parts.push(
      `<g transform="translate(${offsetX}, ${chartTop})">`,
    );

    if (geometry.slices.length === 1) {
      parts.push(
        `<circle cx="${geometry.cx}" cy="${geometry.cy}" r="${geometry.radius}" fill="${geometry.slices[0].color}" stroke="#ffffff" stroke-width="2"/>`,
      );
    } else {
      for (const slice of geometry.slices) {
        parts.push(
          `<path d="${slice.path}" fill="${slice.color}" stroke="#ffffff" stroke-width="2"/>`,
        );
      }
    }

    const legendSlices = geometry.slices.slice(0, 12);

    parts.push(
      `</g>`,
      `<text x="${width - marginX}" y="${chartTop + 16}" text-anchor="end" font-family="Arial, sans-serif" font-size="12" fill="#64748b">${escapeXml(
        model.valueKind === "numeric"
          ? `${model.slices.length} series`
          : `Total: ${formatChartValue(geometry.total, model.unit, model.valueKind)}`,
      )}</text>`,
      `<g transform="translate(${marginX + 6}, ${chartTop + 42})">`,
    );

    legendSlices.forEach((slice, index) => {
      const y = index * 18;

      parts.push(
        `<rect x="0" y="${y - 8}" width="9" height="9" rx="2" fill="${slice.color}"/>`,
        `<text x="15" y="${y}" font-family="Arial, sans-serif" font-size="11" fill="#334155">${escapeXml(
          `${slice.label} — ${slice.display} (${Math.round(slice.percent * 10) / 10}%)`,
        )}</text>`,
      );
    });

    if (geometry.slices.length > legendSlices.length) {
      parts.push(
        `<text x="15" y="${legendSlices.length * 18}" font-family="Arial, sans-serif" font-size="11" fill="#64748b">+${geometry.slices.length - legendSlices.length} more in the data table</text>`,
      );
    }

    parts.push(`</g>`);
  } else {
    const geometry = buildLineGeometry(model, {
      width: width - marginX * 2,
      height: chartHeight,
    });

    parts.push(`<g transform="translate(${marginX}, ${chartTop})">`);

    for (const line of geometry.grid) {
      parts.push(
        `<line x1="${geometry.pad.left}" x2="${geometry.width - geometry.pad.right}" y1="${line.y}" y2="${line.y}" stroke="#e2e8f0" stroke-width="1"/>`,
        `<text x="${geometry.pad.left - 6}" y="${line.y + 3}" text-anchor="end" font-family="Arial, sans-serif" font-size="9" fill="#94a3b8">${escapeXml(line.label)}</text>`,
      );
    }

    for (const item of geometry.series) {
      parts.push(
        `<path d="${item.path}" fill="none" stroke="${item.color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`,
      );

      const showLabels = geometry.series.length === 1 && item.points.length <= 10;

      for (const point of item.points) {
        parts.push(
          `<circle cx="${point.x}" cy="${point.y}" r="2.5" fill="${item.color}"/>`,
        );

        if (showLabels) {
          parts.push(
            `<text x="${point.x}" y="${point.y - 7}" text-anchor="middle" font-family="Arial, sans-serif" font-size="9" fill="#475569">${escapeXml(point.label)}</text>`,
          );
        }
      }
    }

    for (const tick of geometry.xTicks) {
      parts.push(
        `<text x="${tick.x}" y="${geometry.height - 8}" text-anchor="middle" font-family="Arial, sans-serif" font-size="9" fill="#94a3b8">${escapeXml(tick.label)}</text>`,
      );
    }

    parts.push(`</g>`);

    if (geometry.series.length > 1) {
      const legendY = chartTop + chartHeight + 14;

      geometry.series.forEach((item, index) => {
        const x = marginX + index * 190;

        parts.push(
          `<rect x="${x}" y="${legendY - 8}" width="8" height="8" rx="2" fill="${item.color}"/>`,
          `<text x="${x + 13}" y="${legendY}" font-family="Arial, sans-serif" font-size="10" fill="#475569">${escapeXml(item.series.deviceName)}</text>`,
        );
      });
    }
  }

  parts.push(
    `<text x="${marginX}" y="${tableTop}" font-family="Arial, sans-serif" font-size="12" font-weight="700" fill="#0f172a">Data details</text>`,
    `<text x="${marginX}" y="${tableTop + 16}" font-family="Arial, sans-serif" font-size="9" fill="#94a3b8">Time (IST)</text>`,
    `<text x="${marginX + 230}" y="${tableTop + 16}" font-family="Arial, sans-serif" font-size="9" fill="#94a3b8">Series</text>`,
    `<text x="${marginX + 560}" y="${tableTop + 16}" font-family="Arial, sans-serif" font-size="9" fill="#94a3b8">Exact value</text>`,
  );

  visibleRows.forEach((row, index) => {
    const y = tableTop + 32 + index * rowHeight;

    parts.push(
      `<text x="${marginX}" y="${y}" font-family="Arial, sans-serif" font-size="10" fill="#334155">${escapeXml(row.time)}</text>`,
      `<text x="${marginX + 230}" y="${y}" font-family="Arial, sans-serif" font-size="10" fill="#334155">${escapeXml(row.series)}</text>`,
      `<text x="${marginX + 560}" y="${y}" font-family="Arial, sans-serif" font-size="10" fill="#334155">${escapeXml(row.value)}</text>`,
    );
  });

  if (rows.length > maxRows) {
    parts.push(
      `<text x="${marginX}" y="${tableTop + 32 + visibleRows.length * rowHeight + 4}" font-family="Arial, sans-serif" font-size="10" fill="#64748b">+${rows.length - maxRows} more rows in the CSV export</text>`,
    );
  }

  parts.push(`</svg>`);

  return parts.join("");
}

export function buildChartCsv(model: ChartModel): string {
  const lines = [
    `# ${model.metricLabel} chart`,
    `# Range (IST): ${formatRange(model)}`,
    `# Range (UTC): ${model.filters.from} to ${model.filters.to}`,
    `# Bucket: ${model.bucket}`,
    `# Chart type: ${model.chartType}`,
    `# Generated: ${model.generatedAt}`,
    `# Note: ${model.note}`,
    "",
    "time_ist,time_utc,series,device_id,value,label",
  ];

  const rows = model.series
    .flatMap((series) =>
      series.points.map((point) => ({
        timeIst: formatDateTime(point.at, model.bucket),
        timeUtc: point.at,
        series: series.deviceName,
        deviceId: series.deviceId,
        value: point.value,
        label: point.label,
        sort: point.time,
      })),
    )
    .sort((left, right) => left.sort - right.sort);

  for (const row of rows) {
    lines.push(
      [
        row.timeIst,
        row.timeUtc,
        row.series,
        row.deviceId,
        row.value,
        row.label,
      ]
        .map(csvCell)
        .join(","),
    );
  }

  if (model.slices.length > 0) {
    lines.push("", "# slices", "label,value,display");

    for (const slice of model.slices) {
      lines.push([slice.label, slice.value, slice.display].map(csvCell).join(","));
    }
  }

  return lines.join("\r\n");
}

function csvCell(value: string | number): string {
  const text = String(value);

  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function chartFileName(
  model: ChartModel,
  extension: "svg" | "csv",
): string {
  const stamp = model.generatedAt.replace(/[:.]/g, "-").slice(0, 19);
  const metric = model.metric.replace(/[^a-z0-9_-]+/gi, "-") || "chart";

  return `${metric}-chart-${stamp}.${extension}`;
}

export function downloadChartFile(
  filename: string,
  content: string,
  mimeType: string,
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");

  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}
