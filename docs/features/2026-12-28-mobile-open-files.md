# Open files on the phone

Date: 2026-12-28

## Problem

A developer away from the desk gets a PDF, a recording or a log in a thread and cannot look at it on the phone. A file attached to a message was a label that did nothing, and a project file that was not text, an image or a short video ended at "Binary file".

## User flow

1. Tap a file in a message, or a file in the Files tab.
2. A project file downloads with a progress bar and Cancel, which goes back and drops the partial file.
3. The file opens where its type belongs:

| Type                                         | Opens in                                       |
| -------------------------------------------- | ---------------------------------------------- |
| Images, including HEIC                       | The image viewer                               |
| Text, code, Markdown                         | The text viewer                                |
| Video                                        | The video player                               |
| PDF, audio, archives, Office files, the rest | Quick Look on iOS, an installed app on Android |
| HTML, and SVG in a message                   | The text viewer, as source                     |
| Android app packages                         | Nothing. A screen says to use the computer     |

4. After Quick Look or the other app closes, a card with the name, the size and Open remains.

An attachment over 5 MB says so without downloading. When the desktop is away, a file opened before still opens, and any other says "Available when <machine> is back" and loads by itself once it is. A failed download, a file that changed while it loaded, and a type no Android app can open each offer Retry.

## Design

No RPC changes, so this works with desktops already released.

- **The type comes from the name, then the MIME type**, in `lib/file-kinds.ts`. `Attachment.kind` gets no new value: an older phone fails to decode one and loses its connection.
- **Project files load through `fs.readChunk`**, advancing by the bytes each call returned, because older desktops may ignore `length`. Desktops without that method answer with `fs.preview`. Attachments load through `attachments.read` on the server that holds the thread, since those reads are not routed by thread.
- **A changed file is noticed by its size**, which every chunk reports, and by reading the first 48 KB again at the end. No released RPC reports a modified time. `fs.watch` would replace the paths the desktop itself watches.
- **The cache is keyed by server and path** and holds up to 500 MB, evicting the oldest first. Reopening a project file compares its size and first 48 KB before using the copy. A copy opened before the desktop is connected is compared once it is. Each download gets a path of its own, because Android keeps decoded images in memory by path. Removing a server deletes its files.
- **Names are made safe before they reach the disk or another app**, and the type is decided from the safe name, so a trailing dot or space cannot hide an app package.
- **HTML and SVG never reach a WebView or another app.** An SVG in the project is still drawn by `react-native-svg`, which runs no scripts, as before.

## Out of scope

- Noticing an edit past the first 48 KB that keeps the size the same. The cached copy opens until the size or the start changes, or until it is evicted.
- Saving a file to the phone from HinaCode. Quick Look and Android's apps have their own share buttons.
- Attachments over 5 MB. `attachments.read` returns a file in one piece.

## Verification

- `file-kinds.test.ts`, `file-download.test.ts` and `file-cache.test.ts` cover the type rules, blocked types, the chunk loop, a changed file and eviction.
- On the iOS simulator and the Android emulator: open each type from a message and from the Files tab, files just under and over 5 MB, and long and Japanese names. Cancel a large video, change it while it loads, reopen it offline, and reconnect with a file waiting.
