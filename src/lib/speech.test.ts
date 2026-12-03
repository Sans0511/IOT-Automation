import test from "node:test";
import assert from "node:assert/strict";
import {
  appendTranscript,
  chunkSpeechText,
  describeSpeechRecognitionError,
  markdownToSpeechText,
  selectSpeechVoice,
} from "./speech";

test("markdownToSpeechText removes formatting but keeps readable content", () => {
  const markdown = [
    "# Pump status",
    "",
    "**Pump 1** is `ON` and *running* at 30.5% flow.",
    "",
    "- Valve A is open",
    "- Valve B is closed",
    "",
    "[Open dashboard](https://example.com)",
  ].join("\n");

  assert.equal(
    markdownToSpeechText(markdown),
    "Pump status Pump 1 is ON and running at 30.5% flow. Valve A is open Valve B is closed Open dashboard",
  );
});

test("markdownToSpeechText drops fenced code blocks", () => {
  const markdown = "Before.\n\n```js\nconst x = 1;\n```\n\nAfter.";

  assert.equal(markdownToSpeechText(markdown), "Before. After.");
});

test("markdownToSpeechText keeps snake_case intact", () => {
  const markdown = "soil_moisture is low. **State:** OFF";

  assert.equal(
    markdownToSpeechText(markdown),
    "soil_moisture is low. State: OFF",
  );
});

test("markdownToSpeechText converts tables into spoken cells", () => {
  const markdown = [
    "| Device | State |",
    "| --- | --- |",
    "| Pump 1 | ON |",
  ].join("\n");

  assert.equal(markdownToSpeechText(markdown), "Device State Pump 1 ON");
});

test("chunkSpeechText combines short sentences and respects the cap", () => {
  const chunks = chunkSpeechText("Short one. Short two.", 20);

  assert.deepEqual(chunks, ["Short one.", "Short two."]);
  assert.ok(chunks.every((chunk) => chunk.length <= 20));
});

test("chunkSpeechText does not split decimal numbers", () => {
  assert.deepEqual(chunkSpeechText("Moisture is 30.5% now.", 100), [
    "Moisture is 30.5% now.",
  ]);
});

test("chunkSpeechText splits long sentences on word boundaries", () => {
  const text = "One two three four five six seven eight nine ten.";
  const chunks = chunkSpeechText(text, 20);

  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((chunk) => chunk.length <= 20));
  assert.equal(chunks.join(" "), text);
});

test("chunkSpeechText hard-splits a word longer than the cap", () => {
  const chunks = chunkSpeechText("abcdefghijklmnopqrstuvwxyz", 20);

  assert.deepEqual(chunks, ["abcdefghijklmnopqrst", "uvwxyz"]);
});

test("selectSpeechVoice prefers an exact locale match", () => {
  const voices = [
    { name: "English India", lang: "en-IN", localService: true },
    { name: "English US", lang: "en-US", default: true },
  ];

  assert.equal(selectSpeechVoice(voices, "en-IN").voice?.name, "English India");
});

test("selectSpeechVoice falls back to the same base language", () => {
  const voices = [{ name: "Generic English", lang: "en", localService: true }];
  const selection = selectSpeechVoice(voices, "en-IN");

  assert.equal(selection.voice?.name, "Generic English");
});

test("selectSpeechVoice prefers a local voice when several match", () => {
  const voices = [
    { name: "Cloud English", lang: "en-IN", localService: false },
    { name: "Local English", lang: "en-IN", localService: true },
  ];

  assert.equal(
    selectSpeechVoice(voices, "en-IN").voice?.name,
    "Local English",
  );
});

test("selectSpeechVoice falls back to the browser default", () => {
  const voices = [{ name: "English US", lang: "en-US", default: true }];
  const selection = selectSpeechVoice(voices, "en-IN");

  assert.equal(selection.voice?.name, "English US");
  assert.equal(selectSpeechVoice([], "en-IN").voice, null);
});

test("speech recognition errors carry friendly guidance", () => {
  const denied = describeSpeechRecognitionError("not-allowed");
  const noSpeech = describeSpeechRecognitionError("no-speech");
  const unsupported = describeSpeechRecognitionError("unsupported");

  assert.match(denied.message, /Microphone access is blocked/);
  assert.match(denied.hint, /Allow microphone access/);
  assert.match(noSpeech.message, /No speech/);
  assert.match(unsupported.message, /not supported/);
});

test("appendTranscript preserves existing text and spacing", () => {
  assert.equal(appendTranscript("", "  Hello  "), "Hello");
  assert.equal(appendTranscript("Show", "moisture"), "Show moisture");
  assert.equal(appendTranscript("Show   ", "moisture"), "Show moisture");
  assert.equal(appendTranscript("Keep", "   "), "Keep");
});
