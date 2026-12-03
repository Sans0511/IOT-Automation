"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  chunkSpeechText,
  markdownToSpeechText,
  selectSpeechVoice,
  SPEECH_LANGUAGE,
} from "@/lib/speech";

function subscribeToNothing(): () => void {
  return () => {};
}

function getSynthesisSupportedSnapshot(): boolean {
  return (
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof SpeechSynthesisUtterance !== "undefined"
  );
}

function getSynthesisSupportedServerSnapshot(): boolean {
  return false;
}

/**
 * Browser text-to-speech controller.
 *
 * Speech is split into sentence-sized utterances because several mobile
 * browsers cut off long utterances. Only one message can speak at a time and
 * every transition cancels the previous queue.
 */
export function useSpeechSynthesis() {
  const supported = useSyncExternalStore(
    subscribeToNothing,
    getSynthesisSupportedSnapshot,
    getSynthesisSupportedServerSnapshot,
  );
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const synthRef = useRef<SpeechSynthesis | null>(null);
  const voicesRef = useRef<SpeechSynthesisVoice[]>([]);
  const activeIdRef = useRef<string | null>(null);
  const generationRef = useRef(0);

  const stop = useCallback(() => {
    generationRef.current += 1;
    activeIdRef.current = null;
    setSpeakingId(null);

    const synth =
      synthRef.current ??
      (typeof window !== "undefined" ? window.speechSynthesis : null);
    synth?.cancel();
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    const synth = window.speechSynthesis;

    if (!synth || typeof SpeechSynthesisUtterance === "undefined") {
      return;
    }

    synthRef.current = synth;

    const loadVoices = () => {
      voicesRef.current = synth.getVoices();
    };

    // Voices load asynchronously on Chrome and Edge; Safari uses the handler.
    loadVoices();
    synth.addEventListener?.("voiceschanged", loadVoices);
    synth.onvoiceschanged = loadVoices;

    return () => {
      synth.removeEventListener?.("voiceschanged", loadVoices);

      if (synth.onvoiceschanged === loadVoices) {
        synth.onvoiceschanged = null;
      }

      generationRef.current += 1;
      activeIdRef.current = null;
      synth.cancel();
    };
  }, []);

  const waitForVoices = useCallback(
    (synth: SpeechSynthesis, timeoutMs = 1500) =>
      new Promise<SpeechSynthesisVoice[]>((resolve) => {
        const existing = synth.getVoices();

        if (existing.length > 0) {
          voicesRef.current = existing;
          resolve(existing);
          return;
        }

        let settled = false;

        const finish = () => {
          if (settled) {
            return;
          }

          settled = true;
          window.clearInterval(intervalId);
          synth.removeEventListener?.("voiceschanged", finish);
          const voices = synth.getVoices();
          voicesRef.current = voices;
          resolve(voices);
        };

        // Voices populate asynchronously on Chrome/Edge and sometimes slowly.
        const intervalId = window.setInterval(() => {
          if (synth.getVoices().length > 0) {
            finish();
          }
        }, 200);
        synth.addEventListener?.("voiceschanged", finish);
        window.setTimeout(finish, timeoutMs);
      }),
    [],
  );

  const speak = useCallback(
    async (messageId: string, markdown: string) => {
      if (typeof window === "undefined") {
        return;
      }

      const synth = synthRef.current ?? window.speechSynthesis;

      if (!synth || typeof SpeechSynthesisUtterance === "undefined") {
        setNotice("Voice output is not supported in this browser.");
        return;
      }

      const speechText = markdownToSpeechText(markdown);
      const chunks = chunkSpeechText(speechText);

      if (chunks.length === 0) {
        setNotice("There is no text to read aloud.");
        return;
      }

      // Invalidate any earlier playback before queueing the new message.
      generationRef.current += 1;
      const generation = generationRef.current;
      activeIdRef.current = messageId;
      setSpeakingId(messageId);
      setNotice(null);
      synth.cancel();

      // Voices load asynchronously on Chrome/Edge, so wait briefly before
      // giving up on the first click.
      const voices =
        voicesRef.current.length > 0
          ? voicesRef.current
          : await waitForVoices(synth);

      const isCurrent = () =>
        generationRef.current === generation && activeIdRef.current === messageId;

      if (!isCurrent()) {
        return;
      }

      // Farm Copilot speaks English only. Select the best English voice once
      // and reuse it for every chunk in this message.
      const selection = selectSpeechVoice(voices, SPEECH_LANGUAGE);
      setNotice(null);

      const playFrom = (index: number) => {
        if (!isCurrent()) {
          return;
        }

        const chunk = chunks[index];

        if (!chunk) {
          activeIdRef.current = null;
          setSpeakingId((current) => (current === messageId ? null : current));
          return;
        }

        const utterance = new SpeechSynthesisUtterance(chunk);
        utterance.lang = SPEECH_LANGUAGE;
        utterance.rate = 1;
        utterance.pitch = 1;

        if (selection.voice) {
          utterance.voice = selection.voice;
        }

        utterance.onend = () => {
          if (!isCurrent()) {
            return;
          }

          playFrom(index + 1);
        };

        utterance.onerror = (event) => {
          if (!isCurrent()) {
            return;
          }

          if (event.error === "interrupted" || event.error === "canceled") {
            return;
          }

          activeIdRef.current = null;
          setSpeakingId((current) => (current === messageId ? null : current));
          setNotice(
            "Speech playback stopped unexpectedly. Tap the speaker to try again.",
          );
        };

        // Chrome can leave the queue paused after a cancel.
        if (synth.paused) {
          synth.resume();
        }

        synth.speak(utterance);
      };

      playFrom(0);
    },
    [waitForVoices],
  );

  const toggle = useCallback(
    (messageId: string, markdown: string) => {
      if (activeIdRef.current === messageId) {
        stop();
        return;
      }

      void speak(messageId, markdown);
    },
    [speak, stop],
  );

  const dismissNotice = useCallback(() => setNotice(null), []);

  return {
    supported,
    speakingId,
    notice,
    speak,
    toggle,
    stop,
    dismissNotice,
  };
}
