# Project split view

Date: 2026-12-27

## Problem

A [project](2026-12-24-projects.md) starts threads and reports on them in its conversation. To read one of those threads, answer it or stop it, the developer had to leave the conversation and find the way back afterwards.

## User flow

1. Open a project. Its conversation is on the left. The side panel always has the tabs **Threads** and **Context**, and **+** opens Agents, Browser and Artifacts. Agents shows how many are running.
2. Click a thread in the Threads tab, or a thread in the project's messages. It opens inside the Threads tab, and the panel keeps its width. It is the whole thread: transcript, approvals, questions, composer, Stop, terminal and menu.
3. The arrow in the thread's header goes back to the list, at the scroll position it had. **Open as full page** opens the thread as a page. Ctrl or Cmd click opens it in a new workspace tab, and a middle click opens that tab in the background.
4. With a thread open, **+** also lists its own views, such as Changes and Files, under its title. They open as tabs that carry the thread's title, for example "Changes Migrate invoices". The thread's message box stays under Changes, so a comment on a line can be sent from there, and an approval or a question can be answered.
5. Drag the divider to resize. The side panel has one width, shared by every tab, project and thread. Opening a thread or switching tabs does not change it. Double-click brings back the default, which is 38% of the page for a project.
6. The project remembers its open thread and tabs when the developer leaves the page or restarts HinaCode.

Keyboard: opening a thread moves the focus to its composer, and going back moves it to the thread's row. Stop, find, close tab, the terminal and the view shortcuts act on the side that has the focus. Selecting one of the thread's tabs gives the thread's side the focus, so Stop then stops the thread and not the project. The close tab shortcut closes the thread's view first, then the thread. `Ctrl+\` shows or closes the thread beside the project. Back and forward move between pages, not between threads in the panel.

The count on the Threads tab is the number of threads that need the developer. A thread that starts to need them changes the count and its row. It never replaces the open thread or takes the focus.

### An artifact with its thread

An artifact opened on a project's page, from the Artifacts row, a thread's row, a message card or a mention, floats over the dimmed page. The artifact takes about two thirds and the thread that made it takes the rest, live and with its composer.

- The header steps through the thread's artifacts, and the card of the open one is ringed in the transcript. Another card switches the artifact and keeps the thread.
- Escape closes the innermost thing: a menu, then the focus in an editor, then the panel. A terminal keeps its Escape. Closing returns the focus to what opened the panel, and the page keeps its draft and scroll position.
- The thread's menu opens it beside the project or as a full page. Opening one of its views, such as Changes, or its terminal does the same, because the panel has no place for them.
- In a narrow window the panel shows the artifact or the thread, one at a time, starts with the artifact, and returns to it when a card is clicked. A button labelled "Thread" shows the thread.
- An archived thread shows its state and can be reopened. When the thread is deleted or its machine is not connected, a line says so, the artifact takes the full width, and it offers no Ask agent, because no thread would read the question.
- Ask agent writes into the thread's draft. When the thread is hidden, it also shows the thread and moves the focus to its composer.
- The header and its close button are there from the start. Until the artifact is loaded, the panel shows a loading state, or the error with a retry.
- While the panel is open, the threads under it count as hidden, so they notify and stay unread.
- On other pages, and in a project's own window, an artifact still opens in the side panel. That window does not own the thread, so it could not keep a reply typed there.

## Design

- `stores/projectPanels.ts` keeps the open thread and the open tabs of each project, by the id of its conversation, in local storage. It also holds what only matters now: the project on the page, the side that has the focus, and the thread whose transcript is on screen.
- The open thread is the same `ThreadView` as the full page. `PaneThread` gives the components inside it the thread's id where they would otherwise read it from the route.
- Threads and Changes share one `ThreadView`, so the composer is not mounted again between them. The draft, attachments, focus and unfinished IME text survive the switch. The other views replace the thread and its composer.
- The Stop shortcut acts on the thread that has the focus when that thread is busy or has messages waiting for its machine. The rule is the same on every tab and on a sub-agent's transcript. With nothing to stop, the key is left alone.
- Stop goes through `stopThread` from the composer and from the shortcut. It holds the queued messages as well as interrupting, so nothing queued for an offline machine is sent when it reconnects.
- A draft can get a new thread id while it is placed in the cloud or moved to a new sandbox. The panel follows it on any tab, unless the developer opened a different thread in the meantime.
- `showView(threadId, view)` opens a tab in the project's panel when that thread is open there. Every link that shows a file, a diff or a pull request therefore works in both places without knowing where it is.
- A stored thread is not always on screen: the panel can be hidden and the window can be too narrow. `shownBeside` in `lib/openBeside.ts` answers that, and everything that closes the thread asks it first.
- The split needs the wide layout and 720px for the two sides. Below that, a link opens the thread as a page, and the panel over the page shows the list. The stored thread comes back when the window is wide enough.
- The floating panel is `components/FloatingArtifactPanel.tsx`. It holds the same `ThreadView` and `ArtifactDetail` as the other places. `floating` in `stores/projectPanels.ts` names the artifact and the thread, and is not stored. While it is set, `activeThreadId` and `takesPaneRequests` send shortcuts and focus requests to the floating thread. `InFloatingPanel` tells a composer which side it is on, since the same thread can also be open under the panel.
- Two composers can hold one thread's draft. The one under the panel reads the draft again when the panel closes, and only if the text changed.
- The side panel does not mount an artifact that floats, so a document never has two editors.
- A page artifact runs in its own frame, so Escape pressed inside it does not reach the panel. The close button does.
- The workspace split and the project's panel would be two ways to show a second thread, so a project uses only its panel. **Open to the side**, the split button and **Swap split panes** open the thread in the panel when the main side is a project. Other threads keep the workspace split.
- An archived or settled thread stays open and shows its state. A deleted one closes, and the list comes back. A thread that is open in another window says so.
- A transcript on screen in the panel counts as seen under the same rules as a page, and its notifications are dismissed. Under Changes a finished reply stays unseen and still notifies. An approval or a question does not notify there, because it is on screen. If the thread's messages have not loaded, it does notify. A failed load shows its error and Retry in place of the message box.
- Only the main window has the split. A thread link in a [thread window](2026-12-14-thread-windows.md) opens another window.
- The workspace split of two ordinary threads follows the same idea. A thread link in the side pane opens there, and the page stays. A link to a thread that is already on screen moves the focus to its message box. A link on the page still replaces the page and keeps the side pane. Sidebar rows, tabs, the palette and the thread switcher always change the page.
- The composer floats over the transcript, and an approval can make it cover most of a narrow pane. A wheel turned over it scrolls the transcript, unless something under the pointer, such as a long draft, can scroll that way itself. The composer leaves the transcript's scrollbar free.

## Out of scope

- More than one thread beside the project.
- The phone app.

## Verification

- `e2e/features/project-split.feature` covers opening from the list and from a message, an approval and Stop while the project runs, drafts, tabs, answering and stopping a thread from its changes, a restart, a narrow window, a hidden panel and swapping.
- `e2e/features/floating-artifact.feature` covers the floating panel: switching, a running turn, Escape, the draft, scroll position and focus after closing, a narrow window, find, renaming, the terminal shortcut, deleting, Ask agent, a missing thread and the way to the side panel.
- `e2e/features/split-view.feature` covers the workspace split: the wheel and the scrollbar beside a composer, and thread links on each side and from a thread window.
- `sidePanel/ProjectSidePanel.component.test.tsx` covers which side Stop acts on, queued messages after Stop, a draft that is placed while another tab is open, and the composer across tabs.
- `stores/projectPanels.test.ts`, `lib/startThread.test.ts` and `sidePanel/BotView.component.test.tsx` cover the stored state, a draft that changes id in the panel, and the links.
- In the real app, start an instance with `HINACODE_MOCK_CLAUDE=long-turn`, send a message to the project and to a thread beside it, and type and scroll on each side while both stream.
