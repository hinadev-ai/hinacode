import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell } from "electron"
import { Effect, type ManagedRuntime } from "effect"
import { EVENT_CHANNEL, RPC_CHANNEL } from "../shared/channels.ts"
import type { PushEvent, RpcEnvelope } from "../shared/contract.ts"
import { exportArtifact } from "./artifactExport.ts"
import { startFileDrag } from "./dragFile.ts"
import { route } from "./environments/route.ts"
import { askNotificationPermission, notificationPermission } from "./notificationPermission.ts"
import type { AppServices, DesktopCalls } from "./rpc.ts"
import { listOpeners, openWith } from "./openers.ts"
import { externalUrl, isTrustedSender } from "./security.ts"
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

const desktopCalls = (window: BrowserWindow | null, windows: SecondaryWindows): DesktopCalls => ({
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
  reveal: (path) => Effect.sync(() => shell.showItemInFolder(path)),
  openExternal: (url) => {
    const allowed = externalUrl(url)
    return allowed === null
      ? Effect.void
      : Effect.tryPromise(() => shell.openExternal(allowed)).pipe(
          Effect.catch((error) => Effect.logWarning("could not open the browser", error)),
        )
  },
  openers: listOpeners,
  openWith,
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
  notificationPermission,
  askNotificationPermission,
})

const untrustedSender: RpcEnvelope<never> = {
  error: { tag: "UntrustedSender", message: "RPC is only available to the HinaCode window" },
}

export const registerIpc = (
  runtime: ManagedRuntime.ManagedRuntime<AppServices, unknown>,
  appUrl: string,
  windows: SecondaryWindows,
) => {
  ipcMain.handle(RPC_CHANNEL, (event, raw: unknown) =>
    isTrustedSender(event.senderFrame, appUrl)
      ? runtime.runPromise(route(raw, desktopCalls(BrowserWindow.fromWebContents(event.sender), windows)))
      : Promise.resolve(untrustedSender),
  )
}

export const sendToWindows = (encoded: typeof PushEvent.Encoded) => {
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send(EVENT_CHANNEL, encoded)
}
