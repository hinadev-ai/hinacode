import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { ARTIFACT_HEADERS, fileResponse } from "@hinacode/artifacts"
import { diskResponse } from "./diskResponse.ts"
import {
  app,
  autoUpdater,
  BrowserWindow,
  dialog,
  net,
  powerMonitor,
  protocol,
  safeStorage,
  screen,
  session,
  shell,
} from "electron"
import { Effect, Layer, ManagedRuntime, Option, Schema, Stream } from "effect"
import { makeAppLayer } from "./app.ts"
import { electronArtifactInspector } from "./artifactInspector.ts"
import { handleContextMenu } from "./contextMenu.ts"
import { makeDictation } from "./dictation.ts"
import { chromiumDir, moveLegacyProfile } from "./dataDir.ts"
import { keepAppMenu } from "./appMenu.ts"
import { bringToFront, registerIpc, sendToWindows } from "./ipc.ts"
import { appendStall } from "./stallLog.ts"
import { stopLeftovers } from "./leftovers.ts"
import { createNativeNotificationManager } from "./notifications.ts"
import { pullRequestWindows } from "./pullRequestWindows.ts"
import { saveBeforeClose, savePending } from "./pendingSaves.ts"
import { createQuitGuard } from "./quitGuard.ts"
import { parseSavedThreadWindows, threadWindows } from "./threadWindows.ts"
import { createTrayController, keepTraySettings } from "./tray.ts"
import { clampWindowBounds, loadWindowBounds, trackWindowBounds, type WindowBounds } from "./windowBounds.ts"
import {
  artifactRequest,
  attachmentRequest,
  BROWSER_PARTITION,
  externalImageRequest,
  externalImageTarget,
  externalUrl,
  githubAssetId,
  isAllowedNavigation,
  lockDownWebview,
  mediaRequest,
  projectFileRequest,
} from "./security.ts"
import {
  ARTIFACT_PROTOCOL,
  ATTACHMENT_PROTOCOL,
  EVENT_CHANNEL,
  EXTERNAL_IMAGE_PROTOCOL,
  GITHUB_ASSET_PROTOCOL,
  LIQUID_GLASS_ARGUMENT,
  MEDIA_PROTOCOL,
  PROJECT_FILE_PROTOCOL,
  REMOTE_MEDIA_PROTOCOL,
} from "../shared/channels.ts"
import { prepareArtifactHtml } from "../shared/artifactHtml.ts"
import { parseArtifactTheme } from "../shared/artifactTheme.ts"
import { threadWindowEntry } from "../shared/threadWindows.ts"
import { type PushEvent, RpcMethods } from "../shared/contract.ts"
import * as Artifacts from "./services/Artifacts.ts"
import * as Attachments from "./services/Attachments.ts"
import * as ClientSettings from "./services/ClientSettings.ts"
import * as Settings from "./services/Settings.ts"
import * as Environments from "./services/Environments.ts"
import * as Files from "./services/Files.ts"
import * as MediaSources from "./services/MediaSources.ts"
import * as GitHub from "./services/GitHub.ts"
import { safeStorageKeyring } from "./services/Secrets.ts"
import { fetchRemoteMedia, remoteMediaRequest } from "./remoteMedia.ts"
import { startResourceMonitor } from "./resourceMonitor.ts"
import { dropAppImageArgv0, hydratePath } from "./shellPath.ts"
import { liquidGlass } from "./liquidGlass.ts"
import * as Updater from "./updater.ts"
import devIcon from "../../assets/icon-dev.png?asset"
import releaseIcon from "../../assets/icon.png?asset"

const causes = (error: unknown): ReadonlyArray<string> =>
  error instanceof Error ? [error.message, ...causes(error.cause)] : error === undefined ? [] : [String(error)]

const cannotStart = (error: unknown) => {
  console.error("HinaCode cannot start", error)
  dialog.showErrorBox("HinaCode cannot start", [...new Set(causes(error))].join("\n\n"))
}

// FIXME: Electron names the Keychain item `kkcode Safe Storage` after the app
app.setName("kkcode")
// FIXME: Windows shows notifications only for the AUMID the installer sets on the Start Menu shortcut
if (process.platform === "win32") app.setAppUserModelId("app.hinacode")
const dataDirOverride = process.env["HINACODE_USER_DATA"]
// FIXME: only the signed release app opens the login Keychain item without a password prompt
if (!app.isPackaged) app.commandLine.appendSwitch("use-mock-keychain")
const dataDir = dataDirOverride || join(homedir(), app.isPackaged ? ".hinacode" : ".hinacode-dev")
if (!dataDirOverride) {
  try {
    moveLegacyProfile(join(app.getPath("appData"), app.isPackaged ? "kkcode" : "kkcode-dev"), dataDir)
  } catch (error) {
    cannotStart(error)
    process.exit(1)
  }
}
mkdirSync(dataDir, { recursive: true, mode: 0o700 })
app.setPath("userData", chromiumDir(dataDir))
if (!app.requestSingleInstanceLock()) {
  console.error(`HinaCode is already running on ${dataDir}. Set HINACODE_USER_DATA to run another.`)
  app.exit(0)
}
if (!app.isPackaged) startResourceMonitor(dataDir)
const icon = app.isPackaged ? releaseIcon : devIcon
dropAppImageArgv0(process.env)
const shellPath = hydratePath(process.env, join(dataDir, "shell-path"))
protocol.registerSchemesAsPrivileged([
  { scheme: ATTACHMENT_PROTOCOL, privileges: { standard: true, secure: true } },
  // FIXME: Electron needs `stream` for <video> and <audio> to seek with Range requests
  {
    scheme: ARTIFACT_PROTOCOL,
    privileges: { standard: true, secure: true, corsEnabled: true, supportFetchAPI: true, stream: true },
  },
  { scheme: GITHUB_ASSET_PROTOCOL, privileges: { standard: true, secure: true, stream: true } },
  { scheme: PROJECT_FILE_PROTOCOL, privileges: { standard: true, secure: true, stream: true } },
  { scheme: MEDIA_PROTOCOL, privileges: { standard: true, secure: true, stream: true } },
  { scheme: REMOTE_MEDIA_PROTOCOL, privileges: { standard: true, secure: true, stream: true } },
  { scheme: EXTERNAL_IMAGE_PROTOCOL, privileges: { standard: true, secure: true } },
])

type AppRuntime = ManagedRuntime.ManagedRuntime<
  | GitHub.GitHub
  | Files.Files
  | Environments.Environments
  | ClientSettings.ClientSettings
  | Settings.Settings
  | Artifacts.Artifacts
  | MediaSources.MediaSources
  | Attachments.Attachments,
  unknown
>

const decodeCloudFile = Schema.decodeUnknownOption(RpcMethods["fs.preview"].response)

const fetchFromCloud = async (runtime: AppRuntime, environment: string, call: Environments.ForwardedCall) => {
  const envelope = await runtime.runPromise(
    Effect.flatMap(Environments.Environments, (environments) => environments.forward(environment, call)),
  )
  const file = "error" in envelope ? undefined : Option.getOrUndefined(decodeCloudFile(envelope.result))
  return file === undefined ? new Response(null, { status: 404 }) : fetch(file.dataUrl)
}

const withHeaders = (response: Response, extra: Record<string, string>) => {
  const headers = new Headers(response.headers)
  for (const [name, value] of Object.entries(extra)) headers.set(name, value)
  return new Response(response.body, { status: response.status, headers })
}

const sandboxed = (response: Response) => withHeaders(response, { "content-security-policy": "sandbox allow-scripts" })

const artifactResponse = (response: Response) => withHeaders(response, ARTIFACT_HEADERS)

const artifactFile = async (runtime: AppRuntime, target: { id: string; path: string }) => {
  const cloud = await runtime.runPromise(
    Effect.map(Environments.Environments, (environments) => environments.owner("artifact", target.id)),
  )
  if (cloud === undefined)
    return runtime.runPromise(Artifacts.Artifacts.use((artifacts) => artifacts.file(target.id, target.path)))
  const response = await fetchFromCloud(runtime, cloud, { method: "artifacts.file", payload: target })
  if (!response.ok) return null
  return { bytes: new Uint8Array(await response.arrayBuffer()), type: response.headers.get("content-type") ?? "" }
}

const serveAttachments = (runtime: AppRuntime) =>
  protocol.handle(ATTACHMENT_PROTOCOL, async (request) => {
    const target = attachmentRequest(request.url)
    if (target === null) return new Response(null, { status: 404 })
    const { path, environment } = target
    if (environment !== null)
      return fetchFromCloud(runtime, environment, { method: "attachments.read", payload: { path } })
    const file = await runtime
      .runPromise(Attachments.Attachments.use((attachments) => attachments.read(path)))
      .catch(() => undefined)
    return file === undefined ? new Response(null, { status: 403 }) : fetch(file.dataUrl)
  })

const rangeOf = (request: Request): RequestInit => {
  const range = request.headers.get("range")
  return range === null ? {} : { headers: { range } }
}

const serveGitHubAssets = (runtime: AppRuntime) =>
  protocol.handle(GITHUB_ASSET_PROTOCOL, async (request) => {
    const id = githubAssetId(request.url)
    if (id === null) return new Response(null, { status: 404 })
    const signed = await runtime.runPromise(GitHub.GitHub.use((github) => github.assetUrl(id))).catch(() => undefined)
    if (signed === undefined) return new Response(null, { status: 502 })
    if (signed === null) return new Response(null, { status: 404 })
    return net.fetch(signed, rangeOf(request))
  })

const MAX_IMAGE_REDIRECTS = 5
const IMAGE_FETCH_TIMEOUT_MS = 15_000

const fetchExternalImage = async (start: string) => {
  let url = start
  for (let hop = 0; hop <= MAX_IMAGE_REDIRECTS; hop++) {
    const response = await fetch(url, {
      redirect: "manual",
      credentials: "omit",
      headers: { accept: "image/*" },
      signal: AbortSignal.timeout(IMAGE_FETCH_TIMEOUT_MS),
    }).catch(() => null)
    if (response === null) return new Response(null, { status: 502 })
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel()
      const location = response.headers.get("location")
      const next = location === null ? null : externalImageTarget(new URL(location, url).href)
      if (next === null) return new Response(null, { status: 502 })
      url = next
      continue
    }
    const type = response.headers.get("content-type") ?? ""
    if (!response.ok) return new Response(null, { status: response.status })
    if (!type.startsWith("image/")) return new Response(null, { status: 415 })
    return new Response(response.body, {
      status: 200,
      headers: { "content-type": type, "cache-control": "private, max-age=3600" },
    })
  }
  return new Response(null, { status: 502 })
}

const serveExternalImages = () =>
  protocol.handle(EXTERNAL_IMAGE_PROTOCOL, async (request) => {
    const target = externalImageRequest(request.url)
    return target === null ? new Response(null, { status: 404 }) : fetchExternalImage(target)
  })

const serveProjectFiles = (runtime: AppRuntime) =>
  protocol.handle(PROJECT_FILE_PROTOCOL, async (request) => {
    const target = projectFileRequest(request.url)
    if (target === null) return new Response(null, { status: 404 })
    const cloud = await runtime.runPromise(
      Effect.map(Environments.Environments, (environments) => environments.owner("root", target.root)),
    )
    if (cloud !== undefined)
      return sandboxed(await fetchFromCloud(runtime, cloud, { method: "fs.preview", payload: target }))
    const file = await runtime
      .runPromise(Effect.flatMap(Files.Files, (files) => files.resolve(target.root, target.path)))
      .catch(() => null)
    if (file === null) return new Response(null, { status: 403 })
    return sandboxed(await net.fetch(pathToFileURL(file).toString(), rangeOf(request)))
  })

const serveMedia = (runtime: AppRuntime) =>
  protocol.handle(MEDIA_PROTOCOL, async (request) => {
    const target = mediaRequest(request.url)
    if (target === null) return new Response(null, { status: 404 })
    const cloud = await runtime.runPromise(
      Effect.map(Environments.Environments, (environments) => environments.owner("thread", target.threadId)),
    )
    if (cloud !== undefined) {
      const answer = await fetchFromCloud(runtime, cloud, { method: "media.read", payload: target })
      if (!answer.ok) return answer
      const type = answer.headers.get("content-type") ?? ""
      return sandboxed(fileResponse(request, new Uint8Array(await answer.arrayBuffer()), type))
    }
    const file = await runtime
      .runPromise(MediaSources.MediaSources.use((media) => media.locate(target.threadId, target.source, target.kind)))
      .catch(() => null)
    if (file === null) return new Response(null, { status: 404 })
    if (file.from === "artifact") return sandboxed(fileResponse(request, file.bytes, file.type))
    return sandboxed(await diskResponse(request, file.path, file.type))
  })

const serveRemoteMedia = (runtime: AppRuntime) =>
  protocol.handle(REMOTE_MEDIA_PROTOCOL, async (request) => {
    const target = remoteMediaRequest(request.url)
    const { experimental } = await runtime.runPromise(Settings.Settings.use((settings) => settings.get))
    return target === null || !experimental.messageUi
      ? new Response(null, { status: 404 })
      : fetchRemoteMedia(target, request.headers.get("range"))
  })

const serveArtifacts = (runtime: AppRuntime) =>
  protocol.handle(ARTIFACT_PROTOCOL, async (request) => {
    const target = artifactRequest(request.url)
    const file = target === null ? null : await artifactFile(runtime, target)
    if (file === null) return artifactResponse(new Response(null, { status: 404 }))
    if (!file.type.startsWith("text/html")) return artifactResponse(fileResponse(request, file.bytes, file.type))
    const theme = parseArtifactTheme(new URL(request.url).searchParams.get("theme"))
    const html = prepareArtifactHtml(new TextDecoder().decode(file.bytes), theme)
    return artifactResponse(new Response(html, { headers: { "content-type": file.type } }))
  })

const QUIT_TIMEOUT_MS = 5000

const devRendererUrl = app.isPackaged ? undefined : process.env["ELECTRON_RENDERER_URL"]
const appUrl = devRendererUrl ?? pathToFileURL(join(import.meta.dirname, "../renderer/index.html")).href

const httpOnly = (event: Electron.Event<{ url: string }>) => {
  if (!externalUrl(event.url)) event.preventDefault()
}

const keepOnTheWeb = (page: Electron.WebContents) => {
  page.setWindowOpenHandler(({ url }) => {
    const web = externalUrl(url)
    if (web) void page.loadURL(web)
    return { action: "deny" }
  })
  page.on("will-navigate", httpOnly)
  page.on("will-redirect", httpOnly)
}

const limitBrowserPermissions = () => {
  const browser = session.fromPartition(BROWSER_PARTITION)
  browser.setPermissionRequestHandler((_page, permission, respond) =>
    respond(permission === "clipboard-sanitized-write"),
  )
  browser.setPermissionCheckHandler((_page, permission) => permission === "clipboard-sanitized-write")
}

let mainWindow: BrowserWindow | null = null
let readyToQuit = false

const workAreas = () => screen.getAllDisplays().map((display) => display.workArea)

const createWindow = (runtime: AppRuntime, entry?: string, bounds: WindowBounds | null = null) => {
  const isMain = entry === undefined
  const savedBounds = isMain ? loadWindowBounds(dataDir, workAreas()) : bounds
  const window = new BrowserWindow({
    width: savedBounds?.width ?? (entry ? 1200 : 1280),
    height: savedBounds?.height ?? (entry ? 880 : 820),
    ...(savedBounds !== null ? { x: savedBounds.x, y: savedBounds.y } : {}),
    minWidth: 720,
    minHeight: 480,
    show: false,
    ...(liquidGlass ? { transparent: true, backgroundColor: "#00000000" } : { backgroundColor: "#0a0a0a" }),
    title: "HinaCode",
    icon,
    autoHideMenuBar: true,
    ...(process.platform === "darwin" && { titleBarStyle: "hidden", trafficLightPosition: { x: 14, y: 13 } }),
    webPreferences: {
      preload: join(import.meta.dirname, "../preload/index.cjs"),
      sandbox: true,
      contextIsolation: true,
      webviewTag: true,
      additionalArguments: liquidGlass ? [LIQUID_GLASS_ARGUMENT] : [],
    },
  })
  if (isMain) {
    mainWindow = window
    const stopTracking = trackWindowBounds(window, dataDir)
    if (savedBounds?.maximized) window.once("show", () => window.maximize())
    window.on("closed", () => {
      stopTracking()
      if (mainWindow === window) mainWindow = null
    })
  }
  saveBeforeClose(window, () => readyToQuit)
  liquidGlass?.addView(window.getNativeWindowHandle())
  window.webContents.setWindowOpenHandler(({ url }) => {
    const external = externalUrl(url)
    if (external) void shell.openExternal(external)
    return { action: "deny" }
  })
  const stayInApp = (event: Electron.Event<{ url: string; isMainFrame: boolean }>) => {
    if (!isAllowedNavigation(event.url, event.isMainFrame, appUrl)) event.preventDefault()
  }
  window.webContents.on("will-frame-navigate", stayInApp)
  window.webContents.on("will-redirect", stayInApp)
  window.webContents.on("will-attach-webview", (event, preferences, params) => {
    if (!lockDownWebview(preferences as Record<string, unknown>, params)) event.preventDefault()
  })
  window.webContents.on("did-attach-webview", (_event, page) => keepOnTheWeb(page))
  handleContextMenu(window, runtime, appUrl)

  void window.loadURL(entry ? `${appUrl}?${new URLSearchParams({ entry })}` : appUrl)
  return window
}

const ensureMainWindow = (runtime: AppRuntime) => {
  if (mainWindow !== null && !mainWindow.isDestroyed()) {
    bringToFront(mainWindow)
    return mainWindow
  }
  const created = createWindow(runtime)
  bringToFront(created)
  return created
}

const sendWhenLoaded = ({ webContents }: BrowserWindow, event: typeof PushEvent.Encoded) => {
  if (!webContents.isLoadingMainFrame()) return webContents.send(EVENT_CHANNEL, event)
  webContents.once("did-finish-load", () => {
    if (!webContents.isDestroyed()) webContents.send(EVENT_CHANNEL, event)
  })
}

const sendToMainWindow = (runtime: AppRuntime, event: typeof PushEvent.Encoded) => {
  sendWhenLoaded(ensureMainWindow(runtime), event)
}

const sendBackgroundCommand = (runtime: AppRuntime, event: typeof PushEvent.Encoded) => {
  if (mainWindow !== null && !mainWindow.isDestroyed()) sendWhenLoaded(mainWindow, event)
  else sendToMainWindow(runtime, event)
}

const keepQuitGuard = (onChange: (enabled: boolean) => void) =>
  Effect.gen(function* () {
    const settings = yield* ClientSettings.ClientSettings
    const changes = yield* settings.changes
    const initial = yield* settings.get
    onChange(initial.quitGuard)
    yield* changes.pipe(
      Stream.map((next) => next.quitGuard),
      Stream.changes,
      Stream.runForEach((enabled) => Effect.sync(() => onChange(enabled))),
    )
  }).pipe(Effect.scoped)

const openPullRequestWindow = (runtime: AppRuntime) =>
  pullRequestWindows({
    open: (threadId, url) => {
      const window = createWindow(
        runtime,
        `/thread/${encodeURIComponent(threadId)}/pull-request?${new URLSearchParams({ url })}`,
      )
      window.removeMenu()
      return window
    },
    focus: bringToFront,
  })

const threadWindowsPath = join(dataDir, "thread-windows.json")

const savedThreadWindows = () =>
  parseSavedThreadWindows(existsSync(threadWindowsPath) ? readFileSync(threadWindowsPath, "utf8") : "")

const openThreadWindow = (runtime: AppRuntime) =>
  threadWindows({
    open: (threadId, bounds) =>
      createWindow(
        runtime,
        threadWindowEntry(threadId),
        bounds && clampWindowBounds({ ...bounds, maximized: false }, workAreas()),
      ),
    focus: bringToFront,
    save: (windows) => writeFileSync(threadWindowsPath, JSON.stringify(windows)),
    announce: (threadIds) => sendToWindows({ type: "windows.threads", threadIds: [...threadIds] }),
  })

app.whenReady().then(async () => {
  const sbxConfigPath = join(app.getPath("appData"), "sbx", "config.json")
  const dbPath = join(dataDir, "hinacode.sqlite")
  if (!existsSync(dbPath)) {
    for (const suffix of ["", "-wal", "-shm"]) {
      const previous = join(dataDir, `kkcode.sqlite${suffix}`)
      if (existsSync(previous)) renameSync(previous, `${dbPath}${suffix}`)
    }
  }
  const runtime = ManagedRuntime.make(
    makeAppLayer({
      downloadsFolder: app.getPath("downloads"),
      userData: dataDir,
      sbxConfigPath,
      keyring: safeStorageKeyring(safeStorage, process.platform),
      updates: Updater.layer,
      toWindows: (event) => (event.type === "thread.reveal" ? sendToMainWindow(runtime, event) : sendToWindows(event)),
      artifactInspector: electronArtifactInspector,
      onSuspend: (listener) => {
        powerMonitor.on("suspend", listener)
        return () => powerMonitor.off("suspend", listener)
      },
      onResume: (listener) => {
        powerMonitor.on("resume", listener)
        return () => powerMonitor.off("resume", listener)
      },
    }).pipe(Layer.provide(Layer.effectDiscard(Effect.promise(() => shellPath.ready)))),
  )
  const threads = openThreadWindow(runtime)
  const notifications = createNativeNotificationManager({
    onRevealThread: (threadId) => {
      if (threadId !== "") sendToMainWindow(runtime, { type: "thread.reveal", threadId })
      else ensureMainWindow(runtime)
    },
    onReply: (threadId, reply, questionId) => {
      const event = { type: "notification.reply", threadId, reply, questionId } as const
      const threadWindow = threads.get(threadId)
      if (threadWindow) sendWhenLoaded(threadWindow, event)
      else sendBackgroundCommand(runtime, event)
    },
    onAction: (threadId, actionIndex) => {
      sendToWindows({ type: "notification.action", threadId, actionIndex })
    },
  })
  const tray = createTrayController({
    fallbackIconPath: icon,
    actions: {
      revealThread: (threadId) => sendToMainWindow(runtime, { type: "thread.reveal", threadId }),
      newThread: () => sendToMainWindow(runtime, { type: "menu.command", command: "thread.new" }),
      muteNotifications: () =>
        sendBackgroundCommand(runtime, { type: "menu.command", command: "notifications.mute1h" }),
      unmuteNotifications: () =>
        sendBackgroundCommand(runtime, { type: "menu.command", command: "notifications.unmute" }),
      showApp: () => {
        ensureMainWindow(runtime)
      },
      openSettings: () => sendToMainWindow(runtime, { type: "menu.command", command: "settings.open" }),
      checkUpdates: () => sendToMainWindow(runtime, { type: "menu.command", command: "updates.check" }),
      quit: () => app.quit(),
    },
  })
  const quitGuard = createQuitGuard()
  let runningCount = 0
  let quitGuardEnabled = true
  let disposed = false
  const requestQuit = () => {
    const decision = quitGuard.attemptQuit({ enabled: quitGuardEnabled, runningCount })
    if (decision.allow) app.quit()
    else sendToWindows({ type: "quit.armed", runningCount: decision.runningCount })
  }
  app.on("before-quit", (event) => {
    if (readyToQuit) return
    event.preventDefault()
    if (disposed) return
    disposed = true
    notifications.dispose()
    tray.dispose()
    const dispose = () => {
      const disposal = runtime.dispose().catch((cause: unknown) => console.error("runtime dispose failed", cause))
      const timeout = new Promise((resolve) => setTimeout(resolve, QUIT_TIMEOUT_MS))
      return Promise.race([disposal, timeout])
    }
    void Promise.all(BrowserWindow.getAllWindows().map(savePending))
      .then(dispose)
      .then(() => stopLeftovers(dataDir))
      .catch((cause: unknown) => console.error("could not stop what the agents left running", cause))
      .then(() => {
        readyToQuit = true
        app.quit()
      })
  })
  app.on("before-quit", threads.quit)
  autoUpdater.on("before-quit-for-update", threads.quit)
  registerIpc(
    runtime,
    appUrl,
    {
      openPullRequest: openPullRequestWindow(runtime),
      openThread: threads.open,
      closeThread: threads.close,
      threadIds: threads.threadIds,
    },
    {
      dictation: makeDictation(dataDir, (percent) => sendToWindows({ type: "dictation.download", percent })),
      syncTray: (payload) => {
        runningCount = payload.runningCount
        tray.sync(payload)
      },
      showNotification: (request) => notifications.show(request),
      closeNotification: (threadId, questionId) => notifications.close(threadId, questionId),
      testNotification: (title, body) => notifications.test(title, body),
      onRendererStall: (entry) => void runtime.runFork(appendStall(join(dataDir, "renderer-stalls.ndjson"))(entry)),
    },
  )
  powerMonitor.on("resume", () =>
    runtime.runFork(Effect.flatMap(Environments.Environments, (environments) => environments.reconnectAll)),
  )
  app.dock?.setIcon(icon)
  notifications.probeRegistration()
  serveAttachments(runtime)
  serveGitHubAssets(runtime)
  serveProjectFiles(runtime)
  serveArtifacts(runtime)
  serveMedia(runtime)
  serveRemoteMedia(runtime)
  serveExternalImages()
  limitBrowserPermissions()
  app.on("activate", () => {
    if (mainWindow === null) createWindow(runtime)
  })
  app.on("second-instance", () => ensureMainWindow(runtime))
  createWindow(runtime)
  threads.restore(savedThreadWindows())
  runtime.runFork(keepAppMenu(appUrl, dataDir, requestQuit))
  runtime.runFork(keepTraySettings(tray))
  runtime.runFork(
    keepQuitGuard((enabled) => {
      quitGuardEnabled = enabled
      if (!enabled) quitGuard.reset()
    }),
  )
  await runtime.context().catch((error: unknown) => {
    if (disposed) return
    cannotStart(error)
    app.exit(1)
  })
})

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit()
})
