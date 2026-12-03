/**
 * Browser speech helpers.
 *
 * These functions are pure and SSR-safe so the Web Speech hooks can stay thin
 * and the tricky parts (markdown cleanup, chunking, and voice selection) can be
 * unit tested with Node's test runner.
 */

/** Farm Copilot voice uses Indian English only. */
export type SpeechLanguage = "en-IN";

export const SPEECH_LANGUAGE: SpeechLanguage = "en-IN";

/** Long utterances are cut off on several mobile browsers, so keep them small. */
export const MAX_SPEECH_CHUNK_LENGTH = 180;

function stripTableSeparators(text: string): string {
  return text.replace(/^.*$/gm, (line) => {
    const trimmed = line.trim();

    if (
      trimmed.includes("|") &&
      trimmed.includes("-") &&
      /^[|\s:-]+$/.test(trimmed)
    ) {
      return " ";
    }

    return line;
  });
}

/**
 * Converts assistant markdown into natural speech text.
 *
 * Code blocks are dropped instead of read character by character, links keep
 * their label, and formatting markers are removed. The result is collapsed to
 * single spaces because TTS does not need paragraph layout.
 */
export function markdownToSpeechText(markdown: string): string {
  let text = markdown;

  // Remove fenced code blocks entirely. Reading code aloud is rarely useful.
  text = text.replace(/```[\s\S]*?```/g, " ");
  text = text.replace(/~~~[\s\S]*?~~~/g, " ");

  // Keep inline code content but drop the backticks.
  text = text.replace(/`([^`]+)`/g, "$1");

  // Images keep their alt text and links keep their label.
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");

  // Headings, blockquotes, and horizontal rules.
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, "");
  text = text.replace(/^\s{0,3}>\s?/gm, "");
  text = text.replace(/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/gm, " ");

  // Tables become space-separated cell text.
  text = stripTableSeparators(text);
  text = text.replace(/\|/g, " ");

  // List markers.
  text = text.replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, "");

  // Emphasis and strikethrough. The underscore rule keeps snake_case intact.
  text = text.replace(/\*\*([^*]+)\*\*/g, "$1");
  text = text.replace(/__([^_]+)__/g, "$1");
  text = text.replace(/\*([^*\n]+)\*/g, "$1");
  text = text.replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?:;]|$)/g, "$1$2");
  text = text.replace(/~~([^~]+)~~/g, "$1");

  // Remaining HTML and bare URLs.
  text = text.replace(/<[^>]+>/g, " ");
  text = text.replace(/https?:\/\/\S+/g, " ");

  // Markdown escapes and a few common HTML entities.
  text = text.replace(/\\([\\`*_{}[\]()#+\-.!>~|])/g, "$1");
  text = text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");

  // Speak naturally: one space between words, no space before punctuation.
  text = text.replace(/\s+/g, " ").trim();
  text = text.replace(/\s+([,.!?;:])/g, "$1");

  return text.trim();
}

/**
 * Splits speech text into safe chunks.
 *
 * Sentence punctuation is kept with the sentence, and very long sentences are
 * split on word boundaries.
 */
export function chunkSpeechText(
  text: string,
  maxLength = MAX_SPEECH_CHUNK_LENGTH,
): string[] {
  const safeMax = Math.max(20, Math.floor(maxLength));
  const normalized = text.replace(/\s+/g, " ").trim();

  if (!normalized) {
    return [];
  }

  // Protect decimal points (30.5%) and version numbers from sentence splitting.
  const protectedText = normalized.replace(/(\d)\.(?=\d)/g, "$1\u0000");
  const sentences =
    protectedText.match(/[^.!?।]+(?:[.!?।]+(?=\s|$)|$)/g) ?? [protectedText];
  const chunks: string[] = [];
  let current = "";

  const flush = () => {
    const value = current.trim();

    if (value) {
      chunks.push(value);
    }

    current = "";
  };

  const pushLongSentence = (sentence: string) => {
    const words = sentence.split(/\s+/);
    let part = "";

    for (const word of words) {
      if (word.length > safeMax) {
        if (part) {
          chunks.push(part.trim());
          part = "";
        }

        for (let start = 0; start < word.length; start += safeMax) {
          chunks.push(word.slice(start, start + safeMax));
        }

        continue;
      }

      const next = part ? `${part} ${word}` : word;

      if (next.length > safeMax) {
        if (part) {
          chunks.push(part.trim());
        }

        part = word;
      } else {
        part = next;
      }
    }

    if (part.trim()) {
      chunks.push(part.trim());
    }
  };

  for (const rawSentence of sentences) {
    const sentence = rawSentence.replace(/\u0000/g, ".").trim();

    if (!sentence) {
      continue;
    }

    if (sentence.length > safeMax) {
      flush();
      pushLongSentence(sentence);
      continue;
    }

    const next = current ? `${current} ${sentence}` : sentence;

    if (next.length > safeMax) {
      flush();
      current = sentence;
    } else {
      current = next;
    }
  }

  flush();
  return chunks;
}

export interface SpeechVoiceLike {
  readonly name: string;
  readonly lang: string;
  readonly default?: boolean;
  readonly localService?: boolean;
}

export interface SpeechVoiceSelection<T extends SpeechVoiceLike> {
  voice: T | null;
}

function normalizeLanguage(value: string): string {
  return value.replace(/_/g, "-").toLowerCase();
}

function preferredVoice<T extends SpeechVoiceLike>(voices: readonly T[]): T {
  return (
    voices.find((voice) => voice.localService && !voice.default) ??
    voices.find((voice) => voice.localService) ??
    voices.find((voice) => voice.default) ??
    voices[0]
  );
}

/**
 * Prefers an exact locale match, then the same base language, then the browser
 * default. The fallback keeps speech working when a specific locale is missing.
 */
export function selectSpeechVoice<T extends SpeechVoiceLike>(
  voices: readonly T[] | null | undefined,
  language: SpeechLanguage = SPEECH_LANGUAGE,
): SpeechVoiceSelection<T> {
  const list = voices ?? [];

  if (list.length === 0) {
    return { voice: null };
  }

  const target = normalizeLanguage(language);
  const base = target.split("-")[0];
  const exact = list.filter(
    (voice) => normalizeLanguage(voice.lang) === target,
  );

  if (exact.length > 0) {
    return { voice: preferredVoice(exact) };
  }

  const sameBase = list.filter(
    (voice) => normalizeLanguage(voice.lang).split("-")[0] === base,
  );

  if (sameBase.length > 0) {
    return { voice: preferredVoice(sameBase) };
  }

  return {
    voice: list.find((voice) => voice.default) ?? list[0] ?? null,
  };
}

export interface SpeechRecognitionNotice {
  code: string;
  message: string;
  hint: string;
}

/**
 * Maps the Web Speech recognition error codes to friendly English copy.
 */
export function describeSpeechRecognitionError(
  code: string,
): SpeechRecognitionNotice {
  switch (code) {
    case "not-allowed":
    case "service-not-allowed":
      return {
        code,
        message: "Microphone access is blocked.",
        hint: "Allow microphone access for this site in your browser settings, then try again.",
      };
    case "no-speech":
      return {
        code,
        message: "No speech was detected.",
        hint: "Tap the mic and speak clearly.",
      };
    case "audio-capture":
      return {
        code,
        message: "No microphone was found.",
        hint: "Connect a microphone and try again.",
      };
    case "network":
      return {
        code,
        message: "Voice recognition needs a network connection.",
        hint: "Check your connection and try again.",
      };
    case "language-not-supported":
      return {
        code,
        message: "English voice input is not available on this device.",
        hint: "Use Chrome or Edge, or type your message instead.",
      };
    case "unsupported":
      return {
        code,
        message: "Voice input is not supported in this browser.",
        hint: "Use Chrome, Edge, or Safari on HTTPS, or type your message.",
      };
    case "start-failed":
      return {
        code,
        message: "Voice input could not start.",
        hint: "Wait a moment and tap the mic again.",
      };
    case "aborted":
      return {
        code,
        message: "Voice input stopped.",
        hint: "",
      };
    default:
      return {
        code,
        message: "Voice input stopped unexpectedly.",
        hint: "Try again or type your message.",
      };
  }
}

/** Appends a final transcript to the composer without losing existing text. */
export function appendTranscript(existing: string, addition: string): string {
  const next = addition.trim();

  if (!next) {
    return existing;
  }

  const base = existing.replace(/\s+$/, "");
  return base ? `${base} ${next}` : next;
}
