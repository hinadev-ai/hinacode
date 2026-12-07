import { EditStateManager } from "@pierre/diffs/edit"
import { emptyTree, nameOf, useExplorer } from "../../stores/explorer.ts"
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

type SurfaceOf<K extends SurfaceKind> = Extract<PanelSurface, { kind: K }>

interface SurfaceKindSpec<S extends PanelSurface> {
  readonly label: (surface: S) => string
  readonly title: (surface: S) => string
  readonly dirty: (surface: S) => boolean
  readonly discard: (surface: S) => void
}

const editStateKey = (surface: FileSurface) => JSON.stringify([surface.root, surface.path])

const fileUnsaved = (surface: FileSurface) =>
  (useExplorer.getState().byRoot[surface.root] ?? emptyTree).unsaved[surface.path] !== undefined

export const surfaceKinds: { readonly [K in SurfaceKind]: SurfaceKindSpec<SurfaceOf<K>> } = {
  file: {
    label: (surface) => nameOf(surface.path),
    title: (surface) => surface.path,
    dirty: fileUnsaved,
    discard: (surface) => {
      useExplorer.getState().setUnsaved(surface.root, surface.path, null)
      // FIXME: @pierre/diffs cannot clear the state of a mounted editor, so this waits for the closed tab to unmount
      setTimeout(() => EditStateManager.clear("file", editStateKey(surface)))
    },
  },
}

const specOf = <S extends PanelSurface>(surface: S) => surfaceKinds[surface.kind] as unknown as SurfaceKindSpec<S>

export const surfaceLabel = (surface: PanelSurface) => specOf(surface).label(surface)
export const surfaceTitle = (surface: PanelSurface) => specOf(surface).title(surface)
export const surfaceDirty = (surface: PanelSurface) => specOf(surface).dirty(surface)

export const surfaceHost = (surface: PanelSurface): SidePanelViewId => surfaceHosts[surface.kind]

export const openSurface = (threadId: string, surface: PanelSurface) => {
  usePanelTabs.getState().open(threadId, surface)
  useUi.getState().showView(threadId, surfaceHost(surface))
}

export const openFileTab = (
  threadId: string,
  file: { readonly root: string; readonly path: string; readonly mode: TabMode; readonly line?: number | undefined },
) => {
  useExplorer.getState().reveal(file.root, file.path)
  openSurface(threadId, fileSurface(file))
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
  if (closing.some(surfaceDirty)) store.setCloseRequest({ threadId, ids })
  else store.close(threadId, ids)
}

export const confirmClose = () => {
  const store = usePanelTabs.getState()
  const request = store.closeRequest
  if (request === null) return
  const closing = selectThreadTabs(request.threadId)(store).tabs.filter((surface) => request.ids.includes(surface.id))
  store.setCloseRequest(null)
  store.close(request.threadId, request.ids)
  for (const surface of closing) if (surfaceDirty(surface)) specOf(surface).discard(surface)
}
