# Thread windows

Status: Building
Date: 2026-12-14

## Problem

A developer who runs several agents in parallel can watch only one thread at a time. The main window shows one thread beside the sidebar, so following a second agent means switching back and forth, and a second monitor stays empty. Approvals and questions from the thread they are not looking at wait until they notice the sidebar dot or a notification.

## User flow

1. Open a thread in its own window from any of three places:
   - the thread menu (right click a thread in the sidebar, or the menu beside the thread title), item "Open in new window";
   - the window button in the thread header, next to the terminal toggle;
   - the keyboard, `Mod+Alt+O` ("Open thread in new window"), which acts on the thread the main window shows.
2. The new window shows the thread as the main window would, without the sidebar: the header with the thread title and actions, the transcript, the composer with its queue, approvals and questions, the side panel (files, changes, pull requests, browser and the rest) and the terminal drawer. The window title is the thread title.
3. Each thread has at most one window. Opening it again brings that window forward.
4. While a thread has its own window, the main window shows a placeholder in its place with two actions: "Show window" brings the window forward, and "Move back" closes it. The sidebar keeps listing the thread with its status.
5. Closing a thread window returns the thread to the main window with its unsent draft.
6. Archiving or deleting the thread closes its window. A restored window whose thread has not loaded yet, such as one on a remote machine that is still connecting, stays open until the thread arrives.
7. Quitting HinaCode keeps the open thread windows. The next launch reopens them at the same position and size, moved onto a display when the one they were on is gone.
8. Closing the main window leaves the thread windows open. The tray's Show HinaCode item, the Dock icon on macOS, or launching HinaCode again reopens the main window.

Keyboard path: `Mod+Alt+O` pops the current thread out. Inside a thread window the thread shortcuts work as in the main window (composer focus, side panel views, terminal, find, interrupt), and `Mod+W` closes the shown panel tab while focus is in the side panel, and the window otherwise, as in the main window. Shortcuts that switch threads or open app pages (palette, settings, next thread) do nothing in a thread window.

## Design

### Data

```ts
// src/main/threadWindows.ts, persisted at <dataDir>/thread-windows.json
SavedThreadWindow = { threadId: string; bounds: { x; y; width; height } | null }
```

The main process owns the registry of thread windows, keyed by thread id, built on the same open or focus pattern as `pullRequestWindows.ts`. It writes the file when a window opens, when the user closes one, and at quit or before an update installs, with the current bounds. Closing at quit leaves the file as it was, so the next launch can restore it. The file is decoded with a schema, and saved bounds are clamped onto a current display the same way as the main window's.

A renderer learns its role from the `entry` query parameter the main process already passes to secondary windows: no entry is the main window, `/thread/<id>` is a thread window, `/thread/<id>/pull-request` is a pull request window.

### RPC and pushes

- `windows.openThread { threadId }` opens or focuses the window.
- `windows.closeThread { threadId }` closes it ("Move back").
- `windows.threads` returns the thread ids that have a window.
- Push `windows.threads { threadIds }` whenever that set changes.

All four are desktop only. The phone and the web client never call or receive them, and the entry points are hidden in the browser.

### Which window owns a thread

Exactly one window owns each thread: a thread window owns its thread, the main window owns every thread without a window, and a pull request window owns none. Ownership decides:

- Notifications. Every window receives `thread.event`, but only the owner records the unseen outcome and raises the toast or desktop notification. A thread window raises a desktop notification when it is not focused, and clicking it focuses that window. A reply or action typed into the notification is handled by the owner too, so a reply answers the question that window shows. This also stops pull request windows from repeating the main window's notification.
- Drafts and side panel tabs. Drafts, side panel tabs, the side panel view and the open artifact persist to `localStorage`, which all windows share, so a thread opens in a window on the view it had in the other. A window writes only the entries it changed itself, and only for threads it owns, keeping every other stored entry. A side chat belongs to the owner of its parent thread. The main window flushes its pending draft writes before it asks for a thread window, and rereads the thread's draft, tabs, view and artifact when the window closes.
- `thread.reveal` and `artifact.opened`. The main window forwards a reveal of a thread that has a window to `windows.openThread`, which focuses it, and the owner opens the artifact.

Navigation inside a thread window that leaves its thread, such as a fork or a mention of another thread, is blocked. The other thread opens in its own window, so reading along on a second monitor does not pull the main window forward. A thread the main window already shows, a draft and an archived thread go to the main window through `threads.reveal`. The main window keeps the threads it has on screen in `localStorage` and clears them when it closes. A page that shows the "open in another window" placeholder, a hidden panel and a hidden split do not count. A page covered by its own expanded side panel does count: the main window closes the panel to show it.

Approvals, questions and queued messages need no change. They are thread state on the server, reached through RPC and the `thread.updated` push, so they work the same in whichever window shows the thread.

## Out of scope

- Several threads in one secondary window. One thread per window covers the multi-monitor case with the least new UI. Workspace tabs and the split view stay in the main window, which hides the split pane while its thread is popped out.
- Popping out a draft thread that has not been sent yet. It exists only in the main window's memory, so the menu item and header button stay hidden until the first message.
- The phone app and the web client. They keep their single view.

## Verification

- `src/main/threadWindows.test.ts` covers one window per thread, focus on reopen, persistence on open, close and quit, and restoring the saved list.
- Renderer tests cover the draft partitioning across windows, the main window placeholder, and the menu item.
- In the real app: pop a thread out, send a message and approve a request from the thread window, queue a message, close the window and see the draft back in the main window, quit and relaunch to see the window restored.
