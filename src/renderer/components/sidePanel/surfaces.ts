import type { IconComponent } from "@hinacode/icons"
import { RiGitPullRequestLine } from "react-icons/ri"
import { pullRequestNumberLabelOfUrl, repositoryOfPullRequestUrl } from "../../../shared/codeHost.ts"
import { hasSource, previewOf } from "../../lib/filePreview.ts"
import { emptyTree, isMissing, nameOf, parentOf, useExplorer } from "../../stores/explorer.ts"
import {
  fileSurface,
  type FileSurface,
  type PanelSurface,
  selectThreadTabs,
  shownSurface,
  type SurfaceKind,
  surfaceHosts,
  type TabMode,
  usePanelTabs,
} from "../../stores/panelTabs.ts"
import { type SidePanelViewId, useUi } from "../../stores/ui.ts"
import { fileIcon } from "../fileIcon.ts"

type SurfaceOf<K extends SurfaceKind> = Extract<PanelSurface, { kind: K }>

interface SurfaceKindSpec<S extends PanelSurface> {
  readonly label: (surface: S) => string
  readonly title: (surface: S) => string
  readonly detail: (surface: S) => string
  readonly icon: (surface: S) => IconComponent
  readonly missing: (surface: S) => boolean
  readonly dirty: (surface: S) => boolean
  readonly discard: (surface: S) => void
}

const editStateKey = (surface: FileSurface) => JSON.stringify([surface.root, surface.path])

const treeOf = (surface: FileSurface) => useExplorer.getState().byRoot[surface.root] ?? emptyTree

const fileUnsaved = (surface: FileSurface) => treeOf(surface).unsaved[surface.path] !== undefined

const CLEAR_RETRY_MS = 50
const CLEAR_GIVE_UP_MS = 1000

const clearEditState = (key: string, deadline: number) => {
  void import("@pierre/diffs/edit")
    .then(({ EditStateManager }) => {
      const attempt = () => {
        if (EditStateManager.clear("file", key) || Date.now() >= deadline) return
        setTimeout(attempt, CLEAR_RETRY_MS)
      }
      attempt()
    })
    .catch(() => undefined)
}

export const surfaceKinds: { readonly [K in SurfaceKind]: SurfaceKindSpec<SurfaceOf<K>> } = {
  file: {
    label: (surface) => nameOf(surface.path),
    title: (surface) => surface.path,
    detail: (surface) => parentOf(surface.path) || nameOf(surface.root),
    icon: (surface) => fileIcon(nameOf(surface.path)),
    missing: (surface) => isMissing(treeOf(surface), surface.path),
    dirty: fileUnsaved,
    discard: (surface) => {
      useExplorer.getState().setUnsaved(surface.root, surface.path, null)
      // FIXME: @pierre/diffs cannot clear the state of a mounted editor, so this retries until the closed tab unmounts
      setTimeout(() => clearEditState(editStateKey(surface), Date.now() + CLEAR_GIVE_UP_MS))
    },
  },
  "pull-request": {
    label: (surface) => pullRequestNumberLabelOfUrl(surface.url),
    title: (surface) => `${repositoryOfPullRequestUrl(surface.url)} ${pullRequestNumberLabelOfUrl(surface.url)}`,
    detail: (surface) => repositoryOfPullRequestUrl(surface.url),
    icon: () => RiGitPullRequestLine,
    missing: () => false,
    dirty: () => false,
    discard: () => undefined,
  },
}

const specOf = <S extends PanelSurface>(surface: S) => surfaceKinds[surface.kind] as unknown as SurfaceKindSpec<S>

export const surfaceLabel = (surface: PanelSurface) => specOf(surface).label(surface)
export const surfaceTitle = (surface: PanelSurface) => specOf(surface).title(surface)
export const surfaceDetail = (surface: PanelSurface) => specOf(surface).detail(surface)
export const surfaceIcon = (surface: PanelSurface) => specOf(surface).icon(surface)
export const surfaceDirty = (surface: PanelSurface) => specOf(surface).dirty(surface)
export const surfaceMissing = (surface: PanelSurface) => specOf(surface).missing(surface)

export const surfaceHost = (surface: PanelSurface): SidePanelViewId => surfaceHosts[surface.kind]

export const surfaceTabId = (threadId: string, surfaceId: string) =>
  `panel-tab-${encodeURIComponent(threadId)}-${encodeURIComponent(surfaceId)}`
export const surfacePanelId = (threadId: string, host: SidePanelViewId) =>
  `panel-tab-content-${encodeURIComponent(threadId)}-${host}`

export const discardSurface = (surface: PanelSurface) => specOf(surface).discard(surface)

export const openSurface = (threadId: string, surface: PanelSurface) => {
  usePanelTabs.getState().open(threadId, surfaceDirty(surface) ? { ...surface, mode: "kept" } : surface)
  useUi.getState().showView(threadId, surfaceHost(surface))
}

export const openFileTab = (
  threadId: string,
  file: { readonly root: string; readonly path: string; readonly mode: TabMode; readonly line?: number | undefined },
) => {
  useExplorer.getState().reveal(file.root, file.path)
  const surface = fileSurface(file)
  openSurface(threadId, surface)
  const preview = previewOf(file.path)
  if (file.line !== undefined && preview !== null && hasSource(preview)) {
    usePanelTabs.getState().update(threadId, surface.id, (open) => ({ ...open, view: "source" }))
  }
}

export const selectSurface = (threadId: string, surface: PanelSurface) => {
  usePanelTabs.getState().select(threadId, surface.id)
  useUi.getState().showView(threadId, surfaceHost(surface))
}

export const useShownSurface = (threadId: string, host: SidePanelViewId) =>
  usePanelTabs((state) => shownSurface(selectThreadTabs(threadId)(state), host))

export const requestClose = (threadId: string, ids: ReadonlyArray<string>) => {
  const store = usePanelTabs.getState()
  const closing = selectThreadTabs(threadId)(store).tabs.filter((surface) => ids.includes(surface.id))
  const fromPanel = document.activeElement?.closest("[data-side-panel]") != null
  if (closing.some(surfaceDirty)) store.setCloseRequest({ threadId, ids, fromPanel })
  else store.close(threadId, ids)
}

export const confirmClose = () => {
  const store = usePanelTabs.getState()
  const request = store.closeRequest
  if (request === null) return
  const closing = selectThreadTabs(request.threadId)(store).tabs.filter((surface) => request.ids.includes(surface.id))
  store.setCloseRequest(null)
  store.close(request.threadId, request.ids)
  for (const surface of closing) if (surfaceDirty(surface)) discardSurface(surface)
}

export const sidePanelFocusTarget = () =>
  document.querySelector<HTMLElement>(
    "[data-side-panel] [role=tabpanel] [role=tablist] [role=tab][aria-selected=true]",
  ) ??
  document.querySelector<HTMLElement>("[data-side-panel] [role=tree]") ??
  document.querySelector<HTMLElement>("[data-side-panel] section[role=tabpanel]")

export const focusSidePanel = () => sidePanelFocusTarget()?.focus()
