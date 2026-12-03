"use client";

import { useEffect, useState } from "react";
import type { AssistantMessage } from "./types";
import {
  buildChartCsv,
  buildChartSvg,
  buildLineGeometry,
  buildPieGeometry,
  chartFileName,
  downloadChartFile,
  formatDateTime,
  formatRange,
  normalizeChart,
  seriesColor,
  type ChartModel,
  type LineGeometry,
} from "./telemetry-chart";
import { isRecord } from "./utils";

const INLINE_LINE = { width: 760, height: 300 };
const EXPANDED_LINE = { width: 1040, height: 460 };
const INLINE_PIE = 260;
const EXPANDED_PIE = 380;

function readChart(message: AssistantMessage): ChartModel | null {
  const tool = [...message.tools]
    .reverse()
    .find((item) => item.toolName === "getTelemetryChart" && item.output);

  if (!tool || !isRecord(tool.output)) {
    return null;
  }

  return normalizeChart(tool.output);
}

function subtitle(model: ChartModel): string {
  const scope = model.filters.deviceName ?? model.filters.farmName;

  return [scope, formatRange(model), model.bucket === "raw" ? null : `${model.bucket} buckets`]
    .filter(Boolean)
    .join(" · ");
}

function axisFont(expanded: boolean): number {
  return expanded ? 11 : 9;
}

function percentText(value: number): string {
  return `${Math.round(value * 10) / 10}%`;
}

function ExportButtons({ model }: { model: ChartModel }) {
  const buttonClass =
    "inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800";

  return (
    <div className="flex items-center gap-1.5">
      <button
        type="button"
        className={buttonClass}
        onClick={() =>
          downloadChartFile(
            chartFileName(model, "svg"),
            buildChartSvg(model),
            "image/svg+xml;charset=utf-8",
          )
        }
      >
        SVG
      </button>
      <button
        type="button"
        className={buttonClass}
        onClick={() =>
          downloadChartFile(
            chartFileName(model, "csv"),
            buildChartCsv(model),
            "text/csv;charset=utf-8",
          )
        }
      >
        CSV
      </button>
    </div>
  );
}

function LineTooltip({
  geometry,
  active,
  fontSize,
  bucket,
}: {
  geometry: LineGeometry;
  active: { series: number; point: number };
  fontSize: number;
  bucket: ChartModel["bucket"];
}) {
  const item = geometry.series[active.series];
  const point = item?.points[active.point];

  if (!item || !point) {
    return null;
  }

  const lines = [
    formatDateTime(point.at, bucket),
    item.series.deviceName,
    point.label,
  ];
  const width = Math.min(
    240,
    Math.max(120, Math.max(...lines.map((line) => line.length)) * (fontSize * 0.62) + 20),
  );
  const height = lines.length * (fontSize + 4) + 12;
  const left =
    point.x + width + 14 > geometry.width ? point.x - width - 12 : point.x + 12;
  const top = Math.min(
    geometry.height - height - 4,
    Math.max(4, point.y - height - 10),
  );

  return (
    <g pointerEvents="none">
      <line
        x1={point.x}
        x2={point.x}
        y1={geometry.pad.top}
        y2={geometry.height - geometry.pad.bottom}
        className="stroke-slate-300 dark:stroke-slate-600"
        strokeWidth={1}
        strokeDasharray="3 3"
      />
      <rect
        x={left}
        y={top}
        width={width}
        height={height}
        rx={6}
        className="fill-white stroke-slate-300 dark:fill-slate-900 dark:stroke-slate-600"
        strokeWidth={1}
      />
      {lines.map((line, index) => (
        <text
          key={line + index}
          x={left + 9}
          y={top + 15 + index * (fontSize + 4)}
          fontSize={index === 2 ? fontSize + 1 : fontSize}
          fontWeight={index === 2 ? 700 : 400}
          className={
            index === 2
              ? "fill-slate-900 dark:fill-slate-100"
              : "fill-slate-500 dark:fill-slate-400"
          }
        >
          {line}
        </text>
      ))}
    </g>
  );
}

function LineChartView({
  model,
  expanded,
}: {
  model: ChartModel;
  expanded: boolean;
}) {
  const [hover, setHover] = useState<{ series: number; point: number } | null>(
    null,
  );
  const [pinned, setPinned] = useState<{
    series: number;
    point: number;
  } | null>(null);
  const size = expanded ? EXPANDED_LINE : INLINE_LINE;
  const geometry = buildLineGeometry(model, size);
  const active = hover ?? pinned;
  const fontSize = axisFont(expanded);
  const showPointLabels =
    model.valueKind !== "state" &&
    geometry.series.length === 1 &&
    (geometry.series[0]?.points.length ?? 0) <= 10;

  if (geometry.series.length === 0) {
    return null;
  }

  return (
    <svg
      viewBox={`0 0 ${geometry.width} ${geometry.height}`}
      role="img"
      aria-label={`${model.metricLabel} chart`}
      className={expanded ? "h-auto w-full" : "mt-3 h-auto w-full"}
    >
      {geometry.grid.map((line) => (
        <g key={line.value}>
          <line
            x1={geometry.pad.left}
            x2={geometry.width - geometry.pad.right}
            y1={line.y}
            y2={line.y}
            className="stroke-slate-200 dark:stroke-slate-700"
            strokeWidth={1}
          />
          <text
            x={geometry.pad.left - 6}
            y={line.y + 3}
            textAnchor="end"
            fontSize={fontSize}
            className="fill-slate-400 dark:fill-slate-500"
          >
            {line.label}
          </text>
        </g>
      ))}

      {geometry.series.map((item, seriesIndex) => (
        <g key={item.series.deviceId}>
          <path
            d={item.path}
            fill="none"
            stroke={item.color}
            strokeWidth={expanded ? 2.5 : 2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {item.points.map((point, pointIndex) => {
            const isActive =
              active?.series === seriesIndex && active?.point === pointIndex;

            return (
              <g key={`${item.series.deviceId}-${pointIndex}`}>
                <circle
                  cx={point.x}
                  cy={point.y}
                  r={isActive ? 5 : 3}
                  fill={item.color}
                  className="stroke-white dark:stroke-slate-900"
                  strokeWidth={1.5}
                />
                {showPointLabels ? (
                  <text
                    x={point.x}
                    y={point.y - 9}
                    textAnchor="middle"
                    fontSize={fontSize}
                    fontWeight={600}
                    className="fill-slate-500 dark:fill-slate-400"
                  >
                    {point.label}
                  </text>
                ) : null}
              </g>
            );
          })}
        </g>
      ))}

      {geometry.series.map((item, seriesIndex) =>
        item.points.map((point, pointIndex) => (
          <circle
            key={`hit-${item.series.deviceId}-${pointIndex}`}
            cx={point.x}
            cy={point.y}
            r={expanded ? 12 : 10}
            fill="transparent"
            className="cursor-pointer"
            onMouseEnter={() =>
              setHover({ series: seriesIndex, point: pointIndex })
            }
            onMouseLeave={() => setHover(null)}
            onClick={(event) => {
              event.stopPropagation();
              setPinned((previous) =>
                previous?.series === seriesIndex &&
                previous?.point === pointIndex
                  ? null
                  : { series: seriesIndex, point: pointIndex },
              );
            }}
          />
        )),
      )}

      {geometry.xTicks.map((tick) => (
        <text
          key={tick.x}
          x={tick.x}
          y={geometry.height - 8}
          textAnchor="middle"
          fontSize={fontSize}
          className="fill-slate-400 dark:fill-slate-500"
        >
          {tick.label}
        </text>
      ))}

      {active ? (
        <LineTooltip
          geometry={geometry}
          active={active}
          fontSize={fontSize}
          bucket={model.bucket}
        />
      ) : null}
    </svg>
  );
}

function PieChartView({
  model,
  expanded,
}: {
  model: ChartModel;
  expanded: boolean;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const size = expanded ? EXPANDED_PIE : INLINE_PIE;
  const geometry = buildPieGeometry(model, size);

  if (geometry.slices.length === 0 || geometry.total <= 0) {
    return null;
  }

  return (
    <div className="mt-3 flex flex-col items-center gap-4 sm:flex-row sm:items-center">
      <svg
        viewBox={`0 0 ${size} ${size}`}
        role="img"
        aria-label={`${model.metricLabel} pie chart`}
        className="h-48 w-48 shrink-0 sm:h-56 sm:w-56"
      >
        {geometry.slices.length === 1 ? (
          <circle
            cx={geometry.cx}
            cy={geometry.cy}
            r={geometry.radius}
            fill={geometry.slices[0].color}
            className="stroke-white dark:stroke-slate-900"
            strokeWidth={2}
          />
        ) : (
          geometry.slices.map((slice, index) => (
            <path
              key={slice.label}
              d={slice.path}
              fill={slice.color}
              fillOpacity={hover !== null && hover !== index ? 0.45 : 1}
              className="cursor-pointer stroke-white transition-opacity dark:stroke-slate-900"
              strokeWidth={2}
              onMouseEnter={() => setHover(index)}
              onMouseLeave={() => setHover(null)}
            >
              <title>{`${slice.label}: ${slice.display} (${percentText(
                slice.percent,
              )})`}</title>
            </path>
          ))
        )}
        <text
          x={geometry.cx}
          y={geometry.cy - 4}
          textAnchor="middle"
          fontSize={expanded ? 16 : 13}
          fontWeight={700}
          className="fill-slate-700 dark:fill-slate-200"
        >
          {model.valueKind === "numeric"
            ? String(geometry.slices.length)
            : formatChartTotal(geometry.total, model)}
        </text>
        <text
          x={geometry.cx}
          y={geometry.cy + 14}
          textAnchor="middle"
          fontSize={expanded ? 11 : 9}
          className="fill-slate-400 dark:fill-slate-500"
        >
          {model.valueKind === "numeric" ? "series" : "total"}
        </text>
      </svg>

      <ul className="w-full space-y-1.5">
        {geometry.slices.map((slice, index) => (
          <li
            key={slice.label}
            className={`flex items-center justify-between gap-3 rounded-lg px-2 py-1 text-[11px] transition ${
              hover === index
                ? "bg-slate-100 dark:bg-slate-800"
                : "bg-transparent"
            }`}
            onMouseEnter={() => setHover(index)}
            onMouseLeave={() => setHover(null)}
          >
            <span className="flex min-w-0 items-center gap-2">
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: slice.color }}
              />
              <span className="truncate text-slate-600 dark:text-slate-300">
                {slice.label}
              </span>
            </span>
            <span className="shrink-0 font-semibold text-slate-800 dark:text-slate-100">
              {slice.display}
              <span className="ml-1 font-normal text-slate-400 dark:text-slate-500">
                {percentText(slice.percent)}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function formatChartTotal(total: number, model: ChartModel): string {
  if (model.valueKind === "count") {
    return String(Math.round(total));
  }

  if (model.valueKind === "state") {
    return String(Math.round(total));
  }

  return total >= 100 ? String(Math.round(total)) : String(Math.round(total * 10) / 10);
}

function LineLegend({ model }: { model: ChartModel }) {
  if (model.series.length <= 1) {
    return null;
  }

  return (
    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
      {model.series.map((item, index) => (
        <span
          key={item.deviceId}
          className="inline-flex items-center gap-1 text-[10px] text-slate-500 dark:text-slate-400"
        >
          <span
            className="h-1.5 w-1.5 rounded-full"
            style={{ backgroundColor: seriesColor(index) }}
          />
          {item.deviceName}
        </span>
      ))}
    </div>
  );
}

function ChartContent({
  model,
  expanded,
}: {
  model: ChartModel;
  expanded: boolean;
}) {
  if (model.error) {
    return (
      <p className="mt-3 text-xs text-red-600 dark:text-red-400">
        {model.error}
      </p>
    );
  }

  const hasData =
    model.chartType === "pie"
      ? model.slices.length > 0
      : model.series.some((item) => item.points.length > 0);

  if (!hasData) {
    return (
      <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
        {model.note}
      </p>
    );
  }

  return (
    <>
      {model.chartType === "pie" ? (
        <PieChartView model={model} expanded={expanded} />
      ) : (
        <>
          <LineChartView model={model} expanded={expanded} />
          <LineLegend model={model} />
        </>
      )}
      {expanded ? (
        <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
          {model.note}
        </p>
      ) : null}
    </>
  );
}

function ExpandIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-3.5 w-3.5"
      aria-hidden="true"
    >
      <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      className="h-4 w-4"
      aria-hidden="true"
    >
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

export function TelemetryChartCard({
  message,
}: {
  message: AssistantMessage;
}) {
  const model = readChart(message);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) {
      return;
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKeyDown);

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (!model) {
    return null;
  }

  const title = `${model.metricLabel} chart`;
  const hasData =
    model.chartType === "pie"
      ? model.slices.length > 0
      : model.series.some((item) => item.points.length > 0);

  return (
    <>
      <section className="rounded-2xl border border-slate-200 bg-white px-3.5 py-3 shadow-sm dark:border-slate-700 dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">
              {title}
            </p>
            <p className="text-[10px] text-slate-400 dark:text-slate-500">
              {subtitle(model)} IST
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            {model.unit ? (
              <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-300">
                {model.unit}
              </span>
            ) : null}
            <ExportButtons model={model} />
            {hasData ? (
              <button
                type="button"
                onClick={() => setOpen(true)}
                aria-label="Expand chart"
                title="Expand chart"
                className="inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white p-1.5 text-slate-600 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <ExpandIcon />
              </button>
            ) : null}
          </div>
        </div>

        {hasData ? (
          <div
            role="button"
            tabIndex={0}
            title="Click to expand chart"
            aria-label={`${title}. Click to expand.`}
            onClick={() => setOpen(true)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                setOpen(true);
              }
            }}
            className="cursor-zoom-in rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
          >
            <ChartContent model={model} expanded={false} />
          </div>
        ) : (
          <ChartContent model={model} expanded={false} />
        )}

        {!hasData ? null : (
          <p className="mt-2 text-[10px] text-slate-400 dark:text-slate-500">
            {model.note}
          </p>
        )}
      </section>

      {open ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={title}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
          onClick={() => setOpen(false)}
        >
          <div
            className="max-h-[92vh] w-full max-w-5xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-700 dark:bg-slate-900"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-slate-800 dark:text-slate-100">
                  {title}
                </h2>
                <p className="text-xs text-slate-400 dark:text-slate-500">
                  {subtitle(model)} IST
                </p>
              </div>
              <div className="flex items-center gap-2">
                {model.unit ? (
                  <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-300">
                    {model.unit}
                  </span>
                ) : null}
                <ExportButtons model={model} />
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  aria-label="Close chart"
                  className="inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white p-1.5 text-slate-600 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  <CloseIcon />
                </button>
              </div>
            </div>

            <ChartContent model={model} expanded />
          </div>
        </div>
      ) : null}
    </>
  );
}
