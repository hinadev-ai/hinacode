import { app, BrowserWindow, dialog, ipcMain, nativeTheme, session, shell } from "electron"
import { Effect, type ManagedRuntime, Option, Schema } from "effect"
import { EVENT_CHANNEL, RENDERER_STALL_CHANNEL, RPC_CHANNEL } from "../shared/channels.ts"
import { type PushEvent, RendererStall, type RpcEnvelope } from "../shared/contract.ts"
import type { NativeNotification, TrayThreadItem } from "../shared/domain.ts"
import { exportArtifact } from "./artifactExport.ts"
import { openArtifactSnapshot } from "./artifactSnapshot.ts"
import { startFileDrag } from "./dragFile.ts"
import { route } from "./environments/route.ts"
import { APPLICATION_SUPPORT, importProfile, listProfiles } from "./browserProfiles.ts"
import { askNotificationPermission, notificationPermission } from "./notificationPermission.ts"
import type { AppServices, DesktopCalls } from "./rpc.ts"
import { listOpeners, openRemoteWith, openWith } from "./openers.ts"
import { BROWSER_PARTITION, externalUrl, isTrustedSender } from "./security.ts"
import { dispatchTouch, emulateTouch } from "./webviewTouch.ts"

export const bringToFront = (window: BrowserWindow) => {
  if (window.isMinimized()) window.restore()
  window.show()
  // FIXME: macOS won't activate an app behind another one on window.focus() alone
  app.focus({ steal: true })
  window.focus()
}

const showOpenDialog = (window: BrowserWindow | null, options: Electron.OpenDialogOptions) =>
  Effect.promise(() => (window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options)))

export interface SecondaryWindows {
  readonly openPullRequest: (threadId: string, url: string) => void
  readonly openThread: (threadId: string) => void
  readonly closeThread: (threadId: string) => void
  readonly threadIds: () => ReadonlyArray<string>
}

export interface DesktopHooks {
  readonly syncTray?: (payload: {
    readonly attentionCount: number
    readonly runningCount: number
    readonly items: ReadonlyArray<TrayThreadItem>
  }) => void
  readonly showNotification?: (request: NativeNotification) => boolean
  readonly closeNotification?: (threadId: string, questionId?: string) => void
  readonly testNotification?: (title: string, body: string) => boolean
  readonly onRendererStall?: (entry: RendererStall) => void
}

const desktopCalls = (window: BrowserWindow | null, windows: SecondaryWindows, hooks?: DesktopHooks): DesktopCalls => ({
  show: Effect.sync(() => window?.show()),
  focus: Effect.sync(() => {
    if (window) bringToFront(window)
  }),
  openPullRequestWindow: (threadId, url) => Effect.sync(() => windows.openPullRequest(threadId, url)),
  openThreadWindow: (threadId) => Effect.sync(() => windows.openThread(threadId)),
  closeThreadWindow: (threadId) => Effect.sync(() => windows.closeThread(threadId)),
  threadWindows: Effect.sync(windows.threadIds),
  setBadgeCount: (count) => Effect.sync(() => app.setBadgeCount(count)),
  setColorScheme: (scheme) =>
    Effect.sync(() => {
      nativeTheme.themeSource = scheme
    }),
  setWindowTitle: (title, representedFilename) =>
    Effect.sync(() => {
      if (window === null || window.isDestroyed()) return
      window.setTitle(title)
      if (process.platform === "darwin") window.setRepresentedFilename(representedFilename ?? "")
    }),
  syncTray: (payload) => Effect.sync(() => hooks?.syncTray?.(payload)),
  emulateTouch: (webContentsId, enabled) =>
    window === null
      ? Effect.void
      : Effect.tryPromise(() => emulateTouch(window.webContents, webContentsId, enabled)).pipe(
          Effect.catch((error) => Effect.logWarning("could not emulate touch", error)),
        ),
  touch: (webContentsId, touch) =>
    window === null
      ? Effect.void
      : Effect.tryPromise(() => dispatchTouch(window.webContents, webContentsId, touch)).pipe(Effect.ignore),
  browserProfiles:
    process.platform === "darwin" ? Effect.promise(() => listProfiles(APPLICATION_SUPPORT)) : Effect.succeed([]),
  importBrowserProfile: (profile) =>
    Effect.tryPromise({
      try: async () => ({ cookies: await importProfile(session.fromPartition(BROWSER_PARTITION), profile) }),
      catch: (cause) => ({ _tag: "ImportFailed", message: cause instanceof Error ? cause.message : String(cause) }),
    }),
  reveal: (path) => Effect.sync(() => shell.showItemInFolder(path)),
  openExternal: (url) => {
    const allowed = externalUrl(url)
    return allowed === null
      ? Effect.fail({ _tag: "OpenFailed", message: "Not a web address" })
      : Effect.tryPromise({
          try: () => shell.openExternal(allowed),
          catch: (cause) => ({ _tag: "OpenFailed", message: cause instanceof Error ? cause.message : String(cause) }),
        }).pipe(Effect.tapError(({ message }) => Effect.logWarning("could not open the browser", message)))
  },
  openers: listOpeners,
  openWith,
  openRemoteWith,
  dragFile: (path) =>
    Effect.tryPromise({
      try: async () => {
        if (window) await startFileDrag(window.webContents, path)
      },
      catch: (cause) => ({ _tag: "DragFailed", message: cause instanceof Error ? cause.message : String(cause) }),
    }),
  downloadsFolder: app.getPath("downloads"),
  pickFolder: Effect.map(showOpenDialog(window, { properties: ["openDirectory", "createDirectory"] }), (result) =>
    result.canceled ? null : (result.filePaths[0] ?? null),
  ),
  pickFiles: Effect.map(showOpenDialog(window, { properties: ["openFile", "multiSelections"] }), (result) =>
    result.canceled ? [] : result.filePaths,
  ),
  exportArtifact: (request) =>
    Effect.tryPromise({
      try: () => exportArtifact(window, request),
      catch: (cause) => ({ _tag: "ExportFailed", message: cause instanceof Error ? cause.message : String(cause) }),
    }),
  openArtifactSnapshot: (snapshot) =>
    Effect.tryPromise({
      try: () => openArtifactSnapshot(snapshot),
      catch: (cause) => ({ _tag: "OpenFailed", message: cause instanceof Error ? cause.message : String(cause) }),
    }),
  notificationPermission,
  askNotificationPermission,
  showNotification: (request) => Effect.sync(() => hooks?.showNotification?.(request) ?? false),
  closeNotification: (threadId, questionId) => Effect.sync(() => hooks?.closeNotification?.(threadId, questionId)),
  testNotification: (title, body) => Effect.sync(() => hooks?.testNotification?.(title, body) ?? false),
})

const untrustedSender: RpcEnvelope<never> = {
  error: { tag: "UntrustedSender", message: "RPC is only available to the HinaCode window" },
}

const decodeRendererStall = Schema.decodeUnknownOption(RendererStall)

export const registerIpc = (
  runtime: ManagedRuntime.ManagedRuntime<AppServices, unknown>,
  appUrl: string,
  windows: SecondaryWindows,
  hooks?: DesktopHooks,
) => {
  ipcMain.handle(RPC_CHANNEL, (event, raw: unknown) =>
    isTrustedSender(event.senderFrame, appUrl)
      ? runtime.runPromise(route(raw, desktopCalls(BrowserWindow.fromWebContents(event.sender), windows, hooks)))
      : Promise.resolve(untrustedSender),
  )
  if (hooks?.onRendererStall) {
    const onRendererStall = hooks.onRendererStall
    ipcMain.on(RENDERER_STALL_CHANNEL, (event, raw: unknown) => {
      if (!isTrustedSender(event.senderFrame, appUrl)) return
      const decoded = decodeRendererStall(raw)
      if (Option.isSome(decoded)) onRendererStall(decoded.value)
    })
  }
}

export const sendToWindows = (encoded: typeof PushEvent.Encoded) => {
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send(EVENT_CHANNEL, encoded)
}
