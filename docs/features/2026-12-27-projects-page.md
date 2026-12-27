# Projects page

Date: 2026-12-27

## Problem

The sidebar's **Threads** tab started with a section that listed every [project](2026-12-24-projects.md). With more than a few projects it pushed the folders off the screen, showed no folders or activity, and could not be searched by folder. A developer who works in two projects this week saw all of them all the time.

## User flow

1. **Projects** in the sidebar, or **Open projects** in the command palette, opens a page that lists the projects. It is a workspace tab, like Pull requests, so back and forward, closing and a restart work the same.
2. A row shows the project's icon, name, folders, last activity and status. A click opens its conversation. The row's menu, also on right-click, has the project's actions and **Pin**. The `+` starts a thread in one of its folders.
3. The search button opens a field that matches project and folder names. Escape clears it, then closes it. **Sort by** offers recent activity and name, and the choice is remembered on this device.
4. **Pin** puts the project in the sidebar's **Pinned** list with the pinned threads, in the order they were pinned. No project is pinned to begin with.
5. A dot on **Projects** means that a project outside the Pinned list needs the user.
6. A sidebar search in the **Threads** tab finds projects by name, and lists the matching threads that projects started under the project's name.

## Design

- The pin is `Thread.pinnedAt` of the project's conversation. It needs no migration, and it works on a paired machine that has not updated. **Pin** is in the project's row menu, on the page and in the sidebar. The conversation itself has no menu. A reset keeps the conversation's id and so its pin. Reopening an older conversation takes over the pin of the one it replaces. A project that was never opened has no conversation, so pinning it creates the empty draft that opening it would create.
- Archiving a project hides its pin, and restoring it brings the pin back. Deleting it deletes both.
- `useProjectOverviews` computes the status for the page, the pinned rows and the dot, so they cannot disagree. A conversation that needs the user comes first, then threads that wait, then a finished reply, then running work. It uses `needsAttention`, which the Dock badge counts, so a project counted there always shows in the sidebar. As on the Dock badge, a snoozed or settled thread does not ask for the user.
- The sidebar's machine filter hides pinned projects, as it hides pinned threads. The dot then covers them. The page lists projects on every machine.
- `selectSidebarPinned` decides what the Pinned list shows and in which order. Previous and next thread use it too, so they step through the Pinned list first and then the other threads in folders, and skip what the sidebar's filter hides.

## Out of scope

- Reordering pinned projects by drag. Pinned threads cannot be dragged either.
- Archived projects on the page. Settings, Worktrees lists and restores them, as before.
- The phone app. It would need its own Projects screen, a Pin action for a project that also works before the first message, and project rows in its pinned list. The pin itself already reaches it with the thread.

## Verification

- `projectOverviews.test.ts` covers which status wins. `ProjectsPage.component.test.tsx` covers sort, search, status, pin and the empty state.
- `Threads.integration.test.ts` covers the pin through a reset and a reopened conversation.
- `projects-page.feature` covers the page, search, pinning across a restart, the dot, and finding a project's thread from the sidebar.
