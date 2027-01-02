import { SAVE_PENDING, SAVE_TIMEOUT_MS } from "../shared/channels.ts"

interface PageWindow {
  readonly webContents: { executeJavaScript(code: string): Promise<unknown> }
  isDestroyed(): boolean
  close(): void
  on(event: "close", listener: (event: { preventDefault(): void }) => void): unknown
}

const saved = new WeakSet<PageWindow>()
const kept = new Set<Promise<unknown>>()

export const keepWindowsOpen = async <A>(work: Promise<A>) => {
  kept.add(work)
  try {
    return await work
  } finally {
    kept.delete(work)
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const timeToSave = async () => {
  await sleep(SAVE_TIMEOUT_MS)
  if (kept.size === 0) return
  await Promise.allSettled(kept)
  await sleep(SAVE_TIMEOUT_MS)
}

const askPage = async (window: PageWindow) => {
  if (!window.isDestroyed()) await window.webContents.executeJavaScript(`window.${SAVE_PENDING}?.()`)
}

export const savePending = async (window: PageWindow) => {
  if (saved.has(window)) return
  await Promise.race([askPage(window), timeToSave()]).catch((cause: unknown) =>
    console.error("could not save a page", cause),
  )
  saved.add(window)
}

export const saveBeforeClose = (window: PageWindow, quitting: () => boolean) => {
  window.on("close", (event) => {
    if (quitting() || saved.has(window)) return
    event.preventDefault()
    void savePending(window).then(() => {
      if (!window.isDestroyed()) window.close()
    })
  })
}
