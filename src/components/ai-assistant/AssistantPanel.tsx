"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useSpeechRecognition } from "@/hooks/useSpeechRecognition";
import { useSpeechSynthesis } from "@/hooks/useSpeechSynthesis";
import { formatIndiaDateTime } from "@/lib/datetime";
import { appendTranscript } from "@/lib/speech";
import { MessageBubble } from "./MessageBubble";
import { collectPendingConfirmations } from "./confirmations";
import {
  CloseIcon,
  MicIcon,
  NewChatIcon,
  SendIcon,
  SparkleIcon,
  StopIcon,
} from "./icons";
import { STARTER_PROMPTS } from "./starter-prompts";
import {
  ASSISTANT_FORMAT_OPTIONS,
  type AssistantFormat,
  type AssistantQuota,
  type PendingConfirmation,
} from "./types";
import { useIoTAssistant } from "./useIoTAssistant";

function quotaLabel(quota: AssistantQuota): string {
  if (quota.degraded) {
    return "Quota check degraded";
  }

  if (quota.limit <= 0) {
    return "Quota unavailable";
  }

  return `${quota.remaining}/${quota.limit} requests left today`;
}

function quotaTitle(quota: AssistantQuota): string | undefined {
  if (!quota.resetAt) {
    return undefined;
  }

  const reset = formatIndiaDateTime(quota.resetAt);
  return reset === "—" ? undefined : `Resets ${reset}`;
}

export function AssistantPanel({ farmName }: { farmName: string | null }) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const {
    messages,
    isStreaming,
    error,
    quota,
    format,
    setFormat,
    thinking,
    setThinking,
    confirmationStates,
    sendMessage,
    stopStreaming,
    clearConversation,
    confirmAction,
    cancelAction,
    dismissError,
  } = useIoTAssistant();

  const recognition = useSpeechRecognition({
    onFinalTranscript: (transcript) => {
      setInput((current) => appendTranscript(current, transcript));
    },
  });
  const speech = useSpeechSynthesis();
  const abortRecognition = recognition.abort;
  const stopRecognition = recognition.stop;
  const stopSpeaking = speech.stop;

  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);

  const pendingCount = useMemo(
    () =>
      messages.reduce(
        (count, message) =>
          count +
          collectPendingConfirmations(message).filter(
            (confirmation) => !confirmationStates[confirmation.id],
          ).length,
        0,
      ),
    [messages, confirmationStates],
  );

  useEffect(() => {
    if (!open) {
      return;
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isStreaming) {
        setOpen(false);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, isStreaming]);

  useEffect(() => {
    const element = scrollRef.current;

    if (!element || !stickToBottomRef.current) {
      return;
    }

    element.scrollTop = element.scrollHeight;
  }, [messages, isStreaming, open]);

  function handleScroll() {
    const element = scrollRef.current;

    if (!element) {
      return;
    }

    stickToBottomRef.current =
      element.scrollHeight - element.scrollTop - element.clientHeight < 96;
  }

  useEffect(() => {
    if (open) {
      return;
    }

    abortRecognition();
    stopSpeaking();
  }, [open, abortRecognition, stopSpeaking]);

  function handleSubmit(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();

    if (!input.trim() || isStreaming) {
      return;
    }

    const text = input;
    abortRecognition();
    stopSpeaking();
    setInput("");
    stickToBottomRef.current = true;
    void sendMessage(text);
  }

  function handleStarter(prompt: string) {
    if (isStreaming) {
      return;
    }

    abortRecognition();
    stopSpeaking();
    stickToBottomRef.current = true;
    void sendMessage(prompt);
  }

  function handleConfirm(confirmation: PendingConfirmation) {
    abortRecognition();
    stopSpeaking();
    stickToBottomRef.current = true;
    confirmAction(confirmation);
  }

  function handleClearConversation() {
    abortRecognition();
    stopSpeaking();
    clearConversation();
  }

  function handleToggleListening() {
    if (recognition.listening) {
      stopRecognition();
      return;
    }

    stopSpeaking();
    recognition.start();
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => {
          stickToBottomRef.current = true;
          setOpen(true);
        }}
        className="fixed bottom-5 right-5 z-40 inline-flex items-center gap-2 rounded-full bg-emerald-600 px-4 py-3 text-sm font-semibold text-white shadow-lg shadow-emerald-900/25 transition hover:bg-emerald-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-950"
        aria-label="Open Farm Copilot assistant"
      >
        <SparkleIcon className="h-5 w-5" />
        Farm Copilot
        {pendingCount > 0 ? (
          <span className="ml-0.5 rounded-full bg-white px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
            {pendingCount}
          </span>
        ) : null}
      </button>
    );
  }

  return (
    <div className="pointer-events-none fixed inset-0 z-40">
      <div
        className="pointer-events-auto absolute inset-0 bg-slate-950/40 sm:hidden"
        onClick={() => setOpen(false)}
        aria-hidden="true"
      />

      <aside
        role="dialog"
        aria-modal="false"
        aria-labelledby="assistant-title"
        className="pointer-events-auto absolute inset-y-0 right-0 flex w-full max-w-md flex-col overflow-hidden border-l border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900 sm:inset-y-6 sm:right-6 sm:rounded-2xl sm:border"
      >
        <header className="flex items-start justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300">
              <SparkleIcon className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2
                id="assistant-title"
                className="text-sm font-semibold text-slate-900 dark:text-white"
              >
                Farm Copilot
              </h2>
              <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                {farmName ? `Assistant for ${farmName}` : "IoT operations assistant"}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={handleClearConversation}
              disabled={messages.length === 0 && !error && !isStreaming}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-medium text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-40 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
            >
              <NewChatIcon className="h-3.5 w-3.5" />
              New chat
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close assistant"
              className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <CloseIcon className="h-4 w-4" />
            </button>
          </div>
        </header>

        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-2 dark:border-slate-800">
          <label className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
            Format
            <select
              value={format}
              onChange={(event) =>
                setFormat(event.target.value as AssistantFormat)
              }
              className="rounded-md border border-slate-300 bg-white px-1.5 py-1 text-[11px] font-medium text-slate-700 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
              aria-label="Assistant response format"
            >
              {ASSISTANT_FORMAT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            role="switch"
            aria-checked={thinking}
            onClick={() => setThinking((current) => !current)}
            className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-500 transition hover:border-slate-300 hover:text-slate-700 dark:border-slate-700 dark:text-slate-400 dark:hover:border-slate-600 dark:hover:text-slate-200"
          >
            <span
              className={`flex h-3.5 w-6 items-center rounded-full p-0.5 transition ${
                thinking ? "bg-emerald-600" : "bg-slate-300 dark:bg-slate-700"
              }`}
            >
              <span
                className={`h-2.5 w-2.5 rounded-full bg-white transition ${
                  thinking ? "translate-x-2.5" : "translate-x-0"
                }`}
              />
            </span>
            Thinking
          </button>

          {quota ? (
            <span
              title={quotaTitle(quota)}
              className={`ml-auto rounded-full px-2 py-1 text-[10px] font-semibold ${
                quota.degraded
                  ? "bg-amber-100 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300"
                  : quota.remaining <= 0
                    ? "bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300"
                    : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
              }`}
            >
              {quotaLabel(quota)}
            </span>
          ) : null}
        </div>

        <div
          ref={scrollRef}
          onScroll={handleScroll}
          className="flex-1 overflow-y-auto overscroll-contain"
        >
          {messages.length === 0 ? (
            <div className="flex min-h-full flex-col justify-center px-5 py-8">
              <div className="text-center">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300">
                  <SparkleIcon className="h-6 w-6" />
                </div>
                <h3 className="mt-3 text-base font-semibold text-slate-900 dark:text-white">
                  Ask about your farm
                </h3>
                <p className="mx-auto mt-1 max-w-xs text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                  Check live status, read telemetry, review alerts, and prepare
                  pump or valve commands. Control actions always need your
                  explicit confirmation.
                </p>
              </div>

              <div className="mt-5 grid w-full gap-2 sm:grid-cols-2">
                {STARTER_PROMPTS.map((starter) => (
                  <button
                    key={starter.label}
                    type="button"
                    disabled={isStreaming}
                    onClick={() => handleStarter(starter.prompt)}
                    className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-left transition hover:border-emerald-300 hover:bg-emerald-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950 dark:hover:border-emerald-800 dark:hover:bg-emerald-950/30"
                  >
                    <span className="block text-xs font-semibold text-slate-800 dark:text-slate-100">
                      {starter.label}
                    </span>
                    <span className="mt-0.5 block text-[10px] text-slate-500 dark:text-slate-400">
                      {starter.description}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-4 px-4 py-4">
              {messages.map((message) => (
                <MessageBubble
                  key={message.id}
                  message={message}
                  isStreaming={isStreaming}
                  confirmationStates={confirmationStates}
                  onConfirm={handleConfirm}
                  onCancel={cancelAction}
                  speechSupported={speech.supported}
                  isSpeaking={speech.speakingId === message.id}
                  onToggleSpeak={() =>
                    speech.toggle(message.id, message.text)
                  }
                />
              ))}
            </div>
          )}
        </div>

        {error ? (
          <div
            role="alert"
            className="border-t border-red-200 bg-red-50 px-4 py-2.5 dark:border-red-900/60 dark:bg-red-950/30"
          >
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-red-800 dark:text-red-200">
                  {error.message}
                </p>
                {error.hint ? (
                  <p className="mt-0.5 text-[11px] text-red-700 dark:text-red-300">
                    {error.hint}
                  </p>
                ) : null}
              </div>
              <button
                type="button"
                onClick={dismissError}
                aria-label="Dismiss error"
                className="rounded p-0.5 text-red-500 transition hover:bg-red-100 hover:text-red-700 dark:hover:bg-red-950/60 dark:hover:text-red-200"
              >
                <CloseIcon className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        ) : null}

        <form
          onSubmit={handleSubmit}
          className="border-t border-slate-200 px-3 py-3 dark:border-slate-800"
        >
          {recognition.error ? (
            <div
              role="alert"
              className="mb-2 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 dark:border-amber-900/60 dark:bg-amber-950/30"
            >
              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-semibold text-amber-800 dark:text-amber-200">
                  {recognition.error.message}
                </p>
                {recognition.error.hint ? (
                  <p className="mt-0.5 text-[10px] leading-relaxed text-amber-700 dark:text-amber-300">
                    {recognition.error.hint}
                  </p>
                ) : null}
              </div>
              <button
                type="button"
                onClick={recognition.clearError}
                aria-label="Dismiss voice input message"
                className="rounded p-0.5 text-amber-600 transition hover:bg-amber-100 hover:text-amber-800 dark:text-amber-300 dark:hover:bg-amber-950/60"
              >
                <CloseIcon className="h-3 w-3" />
              </button>
            </div>
          ) : null}

          {speech.notice ? (
            <div
              role="alert"
              className="mb-2 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 dark:border-amber-900/60 dark:bg-amber-950/30"
            >
              <p className="min-w-0 flex-1 text-[10px] leading-relaxed text-amber-800 dark:text-amber-200">
                {speech.notice}
              </p>
              <button
                type="button"
                onClick={speech.dismissNotice}
                aria-label="Dismiss voice output message"
                className="rounded p-0.5 text-amber-500 transition hover:bg-amber-100 hover:text-amber-700 dark:text-amber-300 dark:hover:bg-amber-950/60"
              >
                <CloseIcon className="h-3 w-3" />
              </button>
            </div>
          ) : null}

          {recognition.listening || recognition.interim ? (
            <div
              role="status"
              aria-live="polite"
              className="mb-2 flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 dark:border-emerald-900/60 dark:bg-emerald-950/30"
            >
              <span className="mt-1.5 h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500" />
              <p className="min-w-0 flex-1 text-[11px] leading-relaxed text-emerald-700 dark:text-emerald-300">
                <span className="font-semibold">Listening…</span>
                {recognition.interim ? (
                  <span className="ml-1 italic">{recognition.interim}</span>
                ) : (
                  <span className="ml-1 text-emerald-600/80 dark:text-emerald-300/80">
                    Speak now.
                  </span>
                )}
              </p>
              <button
                type="button"
                onClick={stopRecognition}
                className="rounded px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 transition hover:bg-emerald-100 dark:text-emerald-300 dark:hover:bg-emerald-950/60"
              >
                Stop
              </button>
            </div>
          ) : null}

          <div className="flex items-end gap-2">
            <textarea
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing
                ) {
                  event.preventDefault();
                  handleSubmit();
                }
              }}
              rows={2}
              disabled={isStreaming}
              placeholder="Ask about devices, telemetry, or commands…"
              aria-label="Message Farm Copilot"
              className="min-h-11 flex-1 resize-none rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-70 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500"
            />

            <button
              type="button"
              onClick={handleToggleListening}
              disabled={isStreaming}
              aria-pressed={recognition.listening}
              aria-label={
                recognition.listening ? "Stop voice input" : "Start voice input"
              }
              title={
                recognition.supported
                  ? recognition.listening
                    ? "Stop listening"
                    : "Speak your question"
                  : "Voice input is not supported in this browser"
              }
              className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border transition disabled:cursor-not-allowed disabled:opacity-50 ${
                recognition.listening
                  ? "border-emerald-300 bg-emerald-50 text-emerald-600 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
                  : "border-slate-300 bg-white text-slate-500 hover:bg-slate-100 hover:text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
              }`}
            >
              {recognition.listening ? (
                <StopIcon className="h-4 w-4" />
              ) : (
                <MicIcon className="h-4 w-4" />
              )}
            </button>

            {isStreaming ? (
              <button
                type="button"
                onClick={stopStreaming}
                className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <StopIcon className="h-3.5 w-3.5" />
                Stop
              </button>
            ) : (
              <button
                type="submit"
                disabled={!input.trim()}
                className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-xs font-semibold text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <SendIcon className="h-3.5 w-3.5" />
                Send
              </button>
            )}
          </div>

          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[10px] text-slate-400 dark:text-slate-500">
            <span>Enter to send · Shift+Enter for a new line</span>
            <span>Device actions need confirmation</span>
          </div>
        </form>
      </aside>
    </div>
  );
}
