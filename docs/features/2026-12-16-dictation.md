# Dictation

Date: 2026-12-16

## Problem

Describing a bug or a plan to an agent takes a paragraph, and speaking one is faster than typing it. System dictation is missing on Linux, and on other systems it often sends audio to a server. A developer who switches between English, Japanese and Chinese also has to switch its language by hand.

## User flow

1. Turn on Dictation in Settings, Experimental.
2. Press the microphone in the message box or `mod+shift+l`. The first press downloads the speech model, about 240 MB, and shows the progress.
3. Speak. The toolbar shows the level and the time. Press the shortcut again, the stop button or Enter to finish. Holding the shortcut for 300 ms or longer records until it is released or the window loses focus.
4. The text lands where the caret was. Nothing is sent, because the model mishears identifiers and the developer should read the text first.

Escape discards the recording, unless it closes a menu or popup first. Leaving the thread finishes it, and the text waits in that thread's draft. Swapping or promoting split panes keeps it going. Opening the thread in its own window, moving it back and closing the window finish it first, so the text moves with the thread. Turning the setting off discards a recording in any window, but text already being transcribed still arrives. A recording ends by itself after five minutes.

With two panes open, the shortcut dictates into the composer that has focus, or the main pane when none does.

## Design

- **Recording** happens in the renderer with `MediaRecorder`. `decodeAudioData` turns the result into 16 kHz samples, so there is no audio worklet or resampler to own.
- **`dictation.prepare`** downloads the model if needed, starts the engine, waits until the model is loaded and asks macOS for the microphone. The `dictation.download` push carries the percentage. Files come from a pinned Hugging Face revision and are kept only if their SHA-256 matches. When the engine fails, the files are checked again and damaged ones are removed, so the next try downloads them.
- **`dictation.transcribe`** takes the samples and returns text. Both methods are desktop only, so a phone or browser cannot call them, and both refuse while the setting is off.
- **The engine** is sherpa-onnx with SenseVoice int8, in an Electron utility process. A native crash there cannot take down running agents, and killing the process after ten idle minutes frees its 450 MB. Loading and transcribing each give up after a minute.
- **Long recordings** are cut at the quietest point between 10 and 25 seconds, because SenseVoice answers a one-minute recording with a single period. Silent pieces are skipped, because it makes up a word for silence.
- **Insertion** holds the caret's place and moves it along with edits, so typing while speaking is safe. Spaces are added between Latin words and never next to Japanese or Chinese.

SenseVoice took 0.2 s for a six second clip on a desktop CPU and detects the language itself. Whisper large-v3-turbo spells identifiers better but took six seconds and 2.7 GB of memory. Cohere Transcribe took 1.5 s and 3.5 GB, and needs the language chosen first. Both run on sherpa-onnx, so either can become a second model without a new engine.

The model is distributed under the FunASR model license, which asks for attribution. The setting names it.

## Out of scope

- Live text while speaking, a custom word list, cleanup by a language model and cloud engines.
- Dictation on the phone and in the web app.
- Choosing a microphone. The system default is used.

## Verification

`dictation.test.ts` covers the cuts, the silence check and the spacing. `ComposerInput.component.test.tsx` covers insertion. `dictation.integration.test.ts` covers the download and the engine with both faked. For the rest, start the built app with `--use-fake-device-for-media-stream --use-file-for-fake-audio-capture=<clip.wav>` and dictate.
