"use client";

import { ConfirmationCard } from "./ConfirmationCard";
import { Markdown } from "./Markdown";
import { ReportDownloadActions } from "./ReportDownloadActions";
import { SafetyNoticeCard } from "./SafetyNoticeCard";
import { TelemetryChartCard } from "./TelemetryChartCard";
import { collectPendingConfirmations, parseSafetyNotice } from "./confirmations";
import { SparkleIcon, SpeakerIcon, SpeakerMutedIcon } from "./icons";
import type {
  AssistantMessage,
  ConfirmationState,
  PendingConfirmation,
} from "./types";
import { isToolRunning, toolLabel } from "./utils";

function TypingDots() {
  return (
    <div className="inline-flex items-center gap-1 rounded-2xl rounded-tl-sm border border-slate-200 bg-white px-3 py-2.5 shadow-sm dark:border-slate-700 dark:bg-slate-900">
      <span
        className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500"
        style={{ animationDelay: "0ms" }}
      />
      <span
        className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500"
        style={{ animationDelay: "150ms" }}
      />
      <span
        className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500"
        style={{ animationDelay: "300ms" }}
      />
      <span className="sr-only">Assistant is responding</span>
    </div>
  );
}

function ToolActivityList({ message }: { message: AssistantMessage }) {
  // Keep entries that have outputs (completed tool calls) and distinct toolCallIds.
  // Deduplicate by toolName+state so that the same logical tool appearing with
  // the same state is only shown once, but different states show separate badges.
  // Tools with errorText are always kept (cannot deduplicate).
  const seenTools = new Set<string>();
  const uniqueTools = message.tools.filter((tool) => {
    // Always keep entries with errorText (failed tool calls)
    if (tool.errorText !== undefined) {
      return true;
    }
    // For other entries, deduplicate by toolName+state
    const key = `${tool.toolName}:${tool.state}`;
    if (seenTools.has(key)) {
      return false;
    }
    seenTools.add(key);
    return true;
  });

  return (
    <div className="flex flex-wrap gap-1.5">
      {uniqueTools.map((tool) => {
        const failed = tool.state === "output-error" || tool.state === "output-denied";
        const running = isToolRunning(tool.state);

        return (
          <span
            key={tool.toolCallId}
            title={tool.errorText}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-medium ${
              failed
                ? "border-red-200 bg-red-50 text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300"
                : "border-slate-200 bg-slate-50 text-slate-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-400"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                failed
                  ? "bg-red-500"
                  : running
                    ? "animate-pulse bg-amber-500"
                    : "bg-emerald-500"
              }`}
            />
            {tool.toolName === "getTelemetryChart"
              ? "Prepared telemetry chart"
              : toolLabel(tool.toolName)}
            {running ? "…" : ""}
            {failed ? " — failed" : ""}
          </span>
        );
      })}
    </div>
  );
}

export function MessageBubble({
  message,
  isStreaming,
  confirmationStates,
  onConfirm,
  onCancel,
  speechSupported,
  isSpeaking,
  onToggleSpeak,
}: {
  message: AssistantMessage;
  isStreaming: boolean;
  confirmationStates: Record<string, ConfirmationState>;
  onConfirm: (confirmation: PendingConfirmation) => void;
  onCancel: (confirmation: PendingConfirmation) => void;
  speechSupported: boolean;
  isSpeaking: boolean;
  onToggleSpeak: () => void;
}) {
  if (message.role === "user") {
    return (
      <article className="flex justify-end">
        <div className="max-w-[88%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-emerald-600 px-3.5 py-2.5 text-sm leading-relaxed text-white shadow-sm">
          {message.displayText ?? message.text}
        </div>
      </article>
    );
  }

  const confirmations = collectPendingConfirmations(message);
  const safetyNotices = message.tools
    .map(parseSafetyNotice)
    .filter((notice): notice is NonNullable<typeof notice> => Boolean(notice));
  const showTyping =
    isStreaming &&
    !message.text &&
    !message.reasoning &&
    message.tools.length === 0 &&
    !message.error;

  return (
    <article className="flex gap-2.5">
      <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300">
        <SparkleIcon className="h-4 w-4" />
      </div>

      <div className="min-w-0 flex-1 space-y-2">
        {message.reasoning ? (
          <details className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-400">
            <summary className="cursor-pointer select-none font-medium">
              Reasoning
            </summary>
            <p className="mt-2 whitespace-pre-wrap">{message.reasoning}</p>
          </details>
        ) : null}

        {message.text ? (
          <div className="rounded-2xl rounded-tl-sm border border-slate-200 bg-white px-3.5 py-2.5 text-slate-700 shadow-sm dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
            <Markdown text={message.text} />

            {speechSupported && !isStreaming ? (
              <div className="mt-2 flex justify-end border-t border-slate-100 pt-2 dark:border-slate-800">
                <button
                  type="button"
                  onClick={onToggleSpeak}
                  aria-pressed={isSpeaking}
                  aria-label={
                    isSpeaking
                      ? "Stop reading this answer aloud"
                      : "Read this answer aloud"
                  }
                  title={isSpeaking ? "Stop reading" : "Read aloud"}
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition ${
                    isSpeaking
                      ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
                      : "border-slate-200 bg-slate-50 text-slate-500 hover:border-slate-300 hover:text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-400 dark:hover:border-slate-600 dark:hover:text-slate-200"
                  }`}
                >
                  {isSpeaking ? (
                    <SpeakerMutedIcon className="h-3.5 w-3.5" />
                  ) : (
                    <SpeakerIcon className="h-3.5 w-3.5" />
                  )}
                  {isSpeaking ? "Stop" : "Listen"}
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        <ToolActivityList message={message} />

        <ReportDownloadActions message={message} />

        <TelemetryChartCard message={message} />

        {safetyNotices.map((notice) => (
          <SafetyNoticeCard key={notice.toolCallId} notice={notice} />
        ))}

        {confirmations.map((confirmation) => (
          <ConfirmationCard
            key={confirmation.id}
            confirmation={confirmation}
            state={confirmationStates[confirmation.id]}
            disabled={isStreaming}
            onConfirm={() => onConfirm(confirmation)}
            onCancel={() => onCancel(confirmation)}
          />
        ))}

        {message.error ? (
          <p
            role="alert"
            className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300"
          >
            {message.error}
          </p>
        ) : null}

        {message.stopped ? (
          <p className="text-[11px] font-medium text-slate-400 dark:text-slate-500">
            Generation stopped.
          </p>
        ) : null}

        {showTyping ? <TypingDots /> : null}
      </div>
    </article>
  );
}
