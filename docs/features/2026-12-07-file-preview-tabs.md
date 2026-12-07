# File preview tabs and the panel tab model

Status: Building
Date: 2026-12-07

## Problem

The Files view shows one file at a time. A developer reviewing what an agent wrote jumps between a handful of files: the component, its test, the store it calls. Each jump replaces the open file, so going back means finding it in the tree again, and the scroll position and the rendered or source choice are gone. A file the agent names in a reply, such as `src/foo.ts:42`, cannot be opened from the message at all.

Pull requests have the same shape. Several can matter to one thread, and the side panel shows one. A second change (branch `feat/pull-request-tabs`) puts pull requests in tabs, so the tab model has to hold more than files.

## User flow

1. In Files, a click on a file opens it in the preview tab, under the tree. The preview tab's title is in italics. A click on another file replaces the preview tab in place, so browsing never piles up tabs.
2. To keep a file open, double-click it in the tree, double-click its tab, choose Keep open in the tab's context menu, press Enter on the tab, or start editing it. The title turns upright and the next browsed file opens in a new preview tab beside it.
3. Opening a file that already has a tab selects that tab and scrolls to the requested line. It never opens a second tab for the same file.
4. Other ways in:
   - The Changes view's Open file button opens the file in the preview tab.
   - The command palette's file results, a file link in an agent reply (`[foo](src/foo.ts)`, `src/foo.ts:42`, `src/foo.ts#L42`, or an absolute path inside the thread folder) and a file change in the transcript open a kept tab. A link with a line scrolls to that line and marks it.
   - Creating a file in the tree opens it in a kept tab.
5. Tabs close with their close button, a middle click, Delete on a focused tab, `mod+w` while focus is in the side panel, or the context menu: Close, Close others, Close to the right, Close all. Closing the selected tab selects the tab to its right, or the one to its left when it was last. Closing a tab with unsaved edits asks first: Discard closes it and drops the edits, Cancel keeps it.
6. `mod+shift+t` reopens the last closed tab, up to 20 back, as a kept tab.
7. `ctrl+pagedown` and `ctrl+pageup` select the next and previous tab. In the tab strip, Left and Right move between tabs, Home and End jump, Enter keeps the preview tab, and Shift+F10 or the context-menu key opens the menu.
8. Each tab keeps its scroll position, its rendered or source choice for Markdown, HTML and SVG, and its unsaved edits, across tab switches, thread switches and side-panel views. Tabs and the choice survive a restart; scroll positions last for the session.
9. When the agent edits an open file, the tab reloads in place and keeps its scroll position. When a file is renamed or moved from the tree, its tab follows. A file or folder holding unsaved edits cannot be renamed or moved until they are saved. When it is deleted from the tree, its tab closes and its unsaved edits are dropped, so a new file at that path starts clean. When it disappears on disk, its title is struck through and the viewer says it no longer exists.
10. On a phone-sized window the strip becomes a menu button that names the selected tab and lists the others.

### Shortcuts

| Command           | Default         | Notes                                                           |
| ----------------- | --------------- | --------------------------------------------------------------- |
| Close tab         | `mod+w`         | With focus outside the side panel, closes the window as before. |
| Reopen closed tab | `mod+shift+t`   |                                                                 |
| Next tab          | `ctrl+pagedown` | Not in the terminal, which uses it.                             |
| Previous tab      | `ctrl+pageup`   | Not in the terminal.                                            |
| Keep tab open     | none            | From the palette, Enter on the tab, or a double click on it.    |

## Design

### Panel tab model

This section is the contract the pull request tabs build on.

#### Where tabs show

The activity bar stays the way to pick a view. Tabs belong to views: each kind of tab names one host view, and the host view draws the strip directly above the tab's content. Files hosts file tabs. Source control will host pull request tabs.

The strip lists every open tab of the thread, whatever its kind, in one order. Selecting a tab of another kind switches the side panel to that kind's host view. Each host view remembers its own selected tab, so Files shows the file it showed last after a detour through Changes or a pull request.

Other placements were weighed:

- One strip above every view. It would sit above the Browser and Devices views, which already draw their own tab strips, and would put a strip in Details or Git, where nothing opens as a tab.
- Tabs inside Files only. The pull request tabs could not share it.
- Making tabs replace the activity bar, so every view becomes a tab. That reworks every view and the keyboard model for two kinds of document.

#### Types

`src/renderer/stores/panelTabs.ts`:

```ts
type TabMode = "preview" | "kept"

interface FileSurface {
  readonly kind: "file"
  readonly id: string // fileSurfaceId(root, path)
  readonly mode: TabMode
  readonly root: string
  readonly path: string
  readonly view: "rendered" | "source"
  readonly revealLine: number | null
}

type PanelSurface = FileSurface // the pull request change adds `| PullRequestSurface`

interface ThreadTabs {
  readonly tabs: ReadonlyArray<PanelSurface> // strip order
  readonly selected: Readonly<Partial<Record<SidePanelViewId, string>>> // host view to surface id
  readonly closed: ReadonlyArray<PanelSurface> // newest last, at most 20
}
```

- A surface is a tab. `kind` picks its host and how it is drawn. `id` is stable and unique within a thread, and opening a surface whose id is open reuses that tab.
- File ids are `file:` followed by `JSON.stringify([root, path])`. The root is part of the id, so the same relative path in two roots or a remote machine's worktree never collide. A multi-repository thread keeps one root and puts each repository at `<root>/<name>/`, so its paths already start with the repository name and need no extra field.
- Every surface has `mode`. At most one tab per thread is in preview. Pull request surfaces may always be `kept`.
- `revealLine` is a pending request. The viewer scrolls to it and sets it back to `null`, so asking again for the same line scrolls again. Reveals are not persisted.

#### Registry

`surfaceHosts` in `stores/panelTabs.ts` maps each kind to its host view. Two tables beside it, `reopened` and `forgetReveal`, say what opening an open surface keeps and what a stored surface forgets. TypeScript requires an entry per kind.

`src/renderer/components/sidePanel/surfaces.ts` maps each kind to `{ label, title, dirty, discard }`. The strip, the narrow picker and the close confirmation read it, so they have no branch per kind. `dirty(surface)` says whether closing loses edits, and files read the explorer's unsaved set. `discard` drops those edits when the user closes anyway.

#### Operations

Pure functions on `ThreadTabs`, tested in `panelTabs.test.ts`, wrapped by the `usePanelTabs` store with a `threadId` first argument:

| Function                                  | Behaviour                                                                                                                                                                           |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `open(tabs, surface)`                     | Same id open: replace it in place, keeping `kept` over `preview`, and select it. Otherwise a preview replaces the preview tab in place, or is appended. A kept surface is appended. |
| `keep(tabs, id)`                          | Turn the preview tab into a kept tab.                                                                                                                                               |
| `select(tabs, id)`                        | Select the tab in its host view.                                                                                                                                                    |
| `close(tabs, ids)`                        | Remove the tabs and push them on `closed`. A host whose selected tab closed selects the nearest remaining tab of its kind, right first.                                             |
| `closeOthers`, `closeToRight`, `closeAll` | Built on `close`.                                                                                                                                                                   |
| `reopen(tabs)`                            | Pop `closed` and open it kept.                                                                                                                                                      |
| `update(tabs, id, change)`                | Replace a surface through `change`, such as setting a file's `view`.                                                                                                                |
| `retargetFiles(tabs, root, from, to)`     | A renamed or moved file or folder: its tabs take the new path and id and keep their place.                                                                                          |
| `forgetFiles(tabs, root, path)`           | A deleted file or folder: its tabs close and leave the reopen stack.                                                                                                                |
| `adjacent(tabs, id, step)`                | The next or previous tab in strip order, wrapping.                                                                                                                                  |

Helpers in `surfaces.ts` combine the store with the side panel. `openSurface(threadId, surface)` opens a tab and shows its host view. `openFileTab(threadId, { root, path, line?, mode })` also reveals the file in the tree. `selectSurface(threadId, surface)` selects a tab and shows its host. `requestClose(threadId, ids)` closes, or asks first through the close dialog when a surface is dirty. One `CloseTabsDialog`, mounted in `AppShell` beside the other app dialogs, answers the request for any thread, so it still opens when the side panel or the thread view is not on screen. After Discard or Cancel, focus returns to the side panel when it came from there: the selected tab, else the tree, else the panel. `useShownSurface(threadId, host)` is the hook a host view draws from.

#### Persistence

`usePanelTabs` persists `{ threads }` under `hinacode.panelTabs` with zustand's `persist`, version 1. On load the stored value is decoded with an Effect `Schema` of `PanelSurface`, and `normalize` then:

- drops surfaces that do not decode, such as a kind a newer build added;
- drops repeated ids, keeping the first;
- keeps only one preview tab, the selected one if one is selected, and turns the rest into kept tabs;
- drops selections that point at missing tabs or at a view that does not host that kind;
- clears every `revealLine`.

A future version bump adds a step to `migrate`. Version 0 never shipped, so `migrate` has nothing to convert yet.

#### Adding the pull request surface

The pull request change needs four edits and no change to the operations:

1. Add `PullRequestSurface { kind: "pull-request", id, mode: "kept", url, detailTab }`, with `id` set to `pull-request:` followed by the URL, to the `PanelSurface` union and its schema.
2. Add `"pull-request": "pullRequests"` to `surfaceHosts`, entries to `reopened` and `forgetReveal`, and a `surfaceKinds` entry.
3. In the Source control view, draw `<PanelTabStrip thread={thread} host="pullRequests" />` above the selected pull request, from `useShownSurface(thread.id, "pullRequests")`.
4. Open pull requests with `openSurface(threadId, surface)`, and change `detailTab` with `update`.

### Files view

- `stores/explorer.ts` loses `opened`. The tree keeps `expanded`, `selected`, `unsaved` and `naming`. `reveal` only expands and selects; the tab helpers open.
- `FileExplorer` draws the tree, and below the split handle the strip and a `FileViewer` for the shown file tab. With no file tab, the tree fills the view, as it does today with no file open.
- The tree's click opens a preview, its double click a kept tab. Enter opens a preview. Escape in the tree or the viewer moves focus to the tree instead of closing the file; closing is the tab's job.
- The watched set is the expanded folders plus the parent folder of every open file tab of this root. A change in such a folder reloads its listing, which is how a tab learns its file is gone without another rpc.
- Rename, move and delete in the tree call `retarget` or `close` on every thread's tabs for that root. Rename and move refuse an entry that holds unsaved edits. Delete discards the edits of dirty tabs inside the deleted path before closing them.
- A folder that fails to list is recorded as empty, so a tab inside a folder deleted while collapsed shows its file as missing. Refresh, on mount, when a turn ends and from the header button, also reloads the parent folder of every open file tab.

### File viewer

- `FileViewer` takes the surface instead of a path. Its rendered or source choice is the surface's `view`.
- The first edit keeps the file's tab in every thread, and opening a file with unsaved edits always opens a kept tab, so a preview never silently replaces edits.
- Scroll positions live in a module map keyed by thread, surface id and `view`, so rendered Markdown and its source keep separate positions. The viewer saves on scroll and restores once its content has a height, and stops restoring at the user's first wheel, pointer press or key in the scroller. A finished reveal saves the position it scrolled to.
- A pending `revealLine` scrolls its line into the middle of the view and marks it, then the viewer clears it so a later remount does not scroll again.
- Unsaved edits already outlive a remount: `@pierre/diffs` keeps editor state by `editStateKey`, and the explorer keeps the base text. Discarding on close clears both.
- A reload after `fs.changed` keeps the old content on screen while it reads, so the scroll position is not lost.

### Closing with `mod+w`

Electron's File menu Close item takes `mod+w` before the page sees it. Its click now sends the `panelTab.close` menu command to a main window. The command closes the shown tab when focus is in the side panel, and otherwise closes the window. A main window is one showing the app's own document without an `entry`; pull request windows and a detached DevTools window close directly. In the terminal the command does not apply, so `Ctrl+W` reaches the shell on Linux.

### Agent file links

`lib/fileLinks.ts` turns a link target into `{ path, line }` relative to the thread folder, or `null`. It accepts relative paths, absolute paths inside the folder, `file://` URLs, and `:line`, `:line:column` and `#Lline` suffixes. It refuses web URLs, `file://` URLs on another host, folders (a target ending in `/`), `..` segments and anything outside the folder, so a link can only open what the Files view could. The Markdown `a` renderer opens a tab for such links and falls back to the old link for the rest. `fs.read` still checks the path on the main side.

## Out of scope

- Files outside the thread folder. `fs.read` refuses them by design (see the file explorer spec), and opening them read-only would need a new trust boundary.
- Dragging tabs to reorder, and splitting the viewer. Neither is needed to browse and keep files.
- A tab strip in the phone app. `apps/mobile` has no Files view.
- Opening paths from plain text in replies. Only links and file change rows open tabs; guessing paths in prose opens the wrong thing too often.

## Verification

- `stores/panelTabs.test.ts` covers the operations and `normalize`. `lib/fileLinks.test.ts` covers link parsing.
- `sidePanel/PanelTabStrip.component.test.tsx` covers the tablist roles, keyboard, italic preview title, double click to keep, middle click and the close confirmation.
- `e2e/features/file-preview-tabs.feature`: browsing replaces the preview tab, a double click keeps it, closing selects the neighbour, and `mod+shift+t` reopens.
- In the app: browse, keep, edit and close with the keyboard and the pointer, switch threads and come back to the same scroll, open a link from a reply, and watch a tab reload while an agent edits its file.
