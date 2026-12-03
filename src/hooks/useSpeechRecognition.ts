"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  describeSpeechRecognitionError,
  SPEECH_LANGUAGE,
  type SpeechRecognitionNotice,
} from "@/lib/speech";

interface SpeechRecognitionAlternativeLike {
  readonly transcript: string;
  readonly confidence: number;
}

interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  readonly [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionResultListLike {
  readonly length: number;
  readonly [index: number]: SpeechRecognitionResultLike;
}

interface SpeechRecognitionEventLike extends Event {
  readonly resultIndex: number;
  readonly results: SpeechRecognitionResultListLike;
}

interface SpeechRecognitionErrorEventLike extends Event {
  readonly error: string;
  readonly message?: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

interface SpeechRecognitionWindow {
  SpeechRecognition?: SpeechRecognitionConstructor;
  webkitSpeechRecognition?: SpeechRecognitionConstructor;
}

function getRecognitionConstructor(): SpeechRecognitionConstructor | null {
  if (typeof window === "undefined") {
    return null;
  }

  const scoped = window as unknown as SpeechRecognitionWindow;
  return scoped.SpeechRecognition ?? scoped.webkitSpeechRecognition ?? null;
}

function subscribeToNothing(): () => void {
  return () => {};
}

function getRecognitionSupportedSnapshot(): boolean {
  return getRecognitionConstructor() !== null;
}

function getRecognitionSupportedServerSnapshot(): boolean {
  return false;
}

export interface UseSpeechRecognitionOptions {
  onFinalTranscript?: (text: string) => void;
  onError?: (notice: SpeechRecognitionNotice) => void;
}

/**
 * Thin React wrapper around the browser SpeechRecognition API.
 *
 * The hook never auto-restarts, so a failed recognition becomes a visible
 * message rather than a hidden retry loop. It also aborts cleanly on unmount.
 */
export function useSpeechRecognition(
  options: UseSpeechRecognitionOptions = {},
) {
  const { onFinalTranscript, onError } = options;
  const supported = useSyncExternalStore(
    subscribeToNothing,
    getRecognitionSupportedSnapshot,
    getRecognitionSupportedServerSnapshot,
  );
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const [error, setError] = useState<SpeechRecognitionNotice | null>(null);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const finalCallbackRef = useRef(onFinalTranscript);
  const errorCallbackRef = useRef(onError);

  useEffect(() => {
    finalCallbackRef.current = onFinalTranscript;
  }, [onFinalTranscript]);

  useEffect(() => {
    errorCallbackRef.current = onError;
  }, [onError]);

  const disposeRecognition = useCallback(
    (instance: SpeechRecognitionLike) => {
      instance.onresult = null;
      instance.onerror = null;
      instance.onend = null;
      instance.onstart = null;

      try {
        instance.abort();
      } catch {
        // The browser may already have ended the session.
      }
    },
    [],
  );

  const abort = useCallback(() => {
    const instance = recognitionRef.current;
    recognitionRef.current = null;

    if (instance) {
      disposeRecognition(instance);
    }

    setListening(false);
    setInterim("");
  }, [disposeRecognition]);

  const clearError = useCallback(() => setError(null), []);

  const stop = useCallback(() => {
    try {
      recognitionRef.current?.stop();
    } catch {
      // Nothing is listening.
    }
  }, []);

  const start = useCallback(() => {
    const Recognition = getRecognitionConstructor();

    if (!Recognition) {
      const notice = describeSpeechRecognitionError("unsupported");
      setError(notice);
      setListening(false);
      setInterim("");
      errorCallbackRef.current?.(notice);
      return;
    }

    const previous = recognitionRef.current;
    recognitionRef.current = null;

    if (previous) {
      disposeRecognition(previous);
    }

    const instance = new Recognition();
    instance.lang = SPEECH_LANGUAGE;
    instance.continuous = false;
    instance.interimResults = true;
    instance.maxAlternatives = 1;

    instance.onstart = () => {
      setListening(true);
    };

    instance.onresult = (event) => {
      const interimParts: string[] = [];
      const finalParts: string[] = [];

      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        const transcript = result?.[0]?.transcript ?? "";

        if (result?.isFinal) {
          finalParts.push(transcript);
        } else {
          interimParts.push(transcript);
        }
      }

      setInterim(interimParts.join(" "));

      const finalTranscript = finalParts.join(" ").trim();

      if (finalTranscript) {
        finalCallbackRef.current?.(finalTranscript);
      }
    };

    instance.onerror = (event) => {
      if (event.error === "aborted") {
        return;
      }

      const notice = describeSpeechRecognitionError(event.error);
      setError(notice);
      setListening(false);
      setInterim("");
      errorCallbackRef.current?.(notice);
    };

    instance.onend = () => {
      setListening(false);
      setInterim("");

      if (recognitionRef.current === instance) {
        recognitionRef.current = null;
      }
    };

    recognitionRef.current = instance;
    setError(null);
    setInterim("");
    setListening(true);

    try {
      instance.start();
    } catch {
      const notice = describeSpeechRecognitionError("start-failed");
      recognitionRef.current = null;
      setError(notice);
      setListening(false);
      setInterim("");
      errorCallbackRef.current?.(notice);
    }
  }, [disposeRecognition]);

  useEffect(() => {
    return () => {
      const instance = recognitionRef.current;
      recognitionRef.current = null;

      if (instance) {
        disposeRecognition(instance);
      }
    };
  }, [disposeRecognition]);

  return {
    supported,
    listening,
    interim,
    error,
    start,
    stop,
    abort,
    clearError,
  };
}
