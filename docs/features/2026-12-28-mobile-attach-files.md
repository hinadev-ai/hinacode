# Attach files from the phone

Date: 2026-12-28

## Problem

The phone could attach photos and nothing else. A developer with a PDF, a log or a recording on the phone had to move it to the computer before an agent could see it. Attached photos were also lost when the app closed before sending.

## User flow

1. Tap + in the composer. A sheet offers Photos and Files.
2. Files opens the system's file picker. Several files of any type can be chosen, up to 5 MB each. A larger one is named with the limit, and the rest still attach.
3. Photos and images show as thumbnails. Other files show as a chip with an icon, name, size and a remove button.
4. Send waits until the uploads finish. A failed one stays, marked, with a retry button. Sending with one in the draft says to retry or remove it.
5. Without a connection, files stay on the phone and go with the message once the desktop is back.

A draft keeps its files when the app closes. Editing a queued message puts its files back in the draft.

## Design

No RPC changes. Files go through `attachments.stage`, which already takes any type, so this works with desktops already released. `Attachment.kind` gets no new value.

- **`lib/attach-files.ts` holds the rules.** It checks the size the picker reports before reading, and again after, since a provider may report none. An image chosen through Files takes the photo path, which converts HEIC and resizes, so the limit applies to the result.
- **The type comes from the name first.** Android reports `tide.ts` as a video.
- **Each draft file has a copy in the app's documents**, in `draft-files/<id>`. The draft itself stores only its name, type, size and upload state, so typing does not rewrite megabytes. The copy is what a retry, a restart and an offline send read. Removing or sending the file deletes it, and the app deletes copies no draft uses when it starts.
- **An upload cut off by a restart or a lost connection** becomes a file that goes with the message, through the outbox and its 10 MB per message limit.
- **Drafts saved by earlier versions have only text**, and load with no files.
- **`expo-document-picker` is new.** `File.pickFileAsync` in `expo-file-system` reports a cancelled pick for every error, and on Android it does not give the file's name. Its native copy does, but joins that name to a path without checking it, so another app could choose where the copy lands.

## Out of scope

- Videos from the photo library. A small one can be chosen through Files.
- Getting a file back when Android stops the app while the file picker is open. The photo picker can hand its photos to the next start, and they go into the draft. The file picker has no such API. The rest of the draft survives either way.
- Files on the web build, where + opens photos as before and attachments last until the page closes.

## Verification

- `attach-files.test.ts` covers the size limit, the image path, retry, a lost connection, the 10 MB limit, removing during an upload and the type sent. `drafts.test.ts` covers old drafts and restarts.
- On the iOS simulator and the Android emulator: attach each type from Files, files just under and over 5 MB, and long and Japanese names. Restart with a draft, send offline and reconnect, and edit a queued message. Check the stored attachment and the prompt the agent receives.
