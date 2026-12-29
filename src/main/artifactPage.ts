import { BrowserWindow } from "electron"

const SETTLE_MS = 1000
const LOAD_TIMEOUT_MS = 15_000

interface ArtifactPageOptions {
  readonly url: string
  readonly size?: { readonly width: number; readonly height: number }
  readonly session?: Electron.Session
  readonly timeoutMs?: number
  readonly prepare?: (page: Electron.WebContents) => Promise<unknown>
}

const isRefusedNavigation = (error: unknown, url: string) =>
  error instanceof Error && "code" in error && error.code === "ERR_ABORTED" && "url" in error && error.url !== url

const load = (page: BrowserWindow, url: string) =>
  page.loadURL(url).catch((error: unknown) => {
    if (!isRefusedNavigation(error, url)) throw error
  })

export const withArtifactPage = async <T>(
  { url, size, session, timeoutMs = LOAD_TIMEOUT_MS, prepare }: ArtifactPageOptions,
  use: (page: Electron.WebContents) => Promise<T>,
) => {
  const page = new BrowserWindow({
    show: false,
    ...(size === undefined ? {} : { width: size.width, height: size.height, useContentSize: true }),
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      ...(session === undefined ? {} : { session }),
    },
  })
  page.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
  page.webContents.on("will-navigate", (event) => event.preventDefault())
  const settled = async () => {
    if (prepare !== undefined) {
      await page.loadURL("about:blank")
      await prepare(page.webContents)
    }
    await load(page, url)
    await page.webContents.executeJavaScript(
      `document.fonts.ready.then(() => new Promise((settle) => setTimeout(settle, ${SETTLE_MS})))`,
    )
    return use(page.webContents)
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`The artifact did not settle within ${timeoutMs / 1000} seconds.`)),
      timeoutMs,
    )
  })
  const work = settled()
  work.catch(() => undefined)
  try {
    return await Promise.race([work, timedOut])
  } finally {
    clearTimeout(timer)
    page.destroy()
  }
}
