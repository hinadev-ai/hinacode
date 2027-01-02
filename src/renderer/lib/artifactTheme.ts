import { useEffect, useSyncExternalStore } from "react"
import { type ArtifactTheme, THEME_TOKENS } from "../../shared/artifactTheme.ts"
import { callPromise } from "./rpc.ts"

export const currentTheme = (): ArtifactTheme => {
  // oxlint-disable-next-line hinacode/no-layout-read-in-snapshot -- cached after first read and refreshed only on root attribute mutation
  const style = getComputedStyle(document.documentElement)
  return {
    scheme: document.documentElement.classList.contains("dark") ? "dark" : "light",
    tokens: Object.fromEntries(
      THEME_TOKENS.map((token) => [token, style.getPropertyValue(token).trim()]),
    ) as ArtifactTheme["tokens"],
  }
}

let cachedTheme: string | null = null
let activeObservers = 0
let observer: MutationObserver | null = null
const listeners = new Set<() => void>()

const refreshTheme = () => {
  const next = JSON.stringify(currentTheme())
  if (next === cachedTheme) return
  cachedTheme = next
  for (const listener of listeners) listener()
}

export const onThemeChange = (listener: () => void) => {
  listeners.add(listener)
  if (activeObservers === 0) {
    observer = new MutationObserver(refreshTheme)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme", "style"] })
  }
  activeObservers++
  return () => {
    listeners.delete(listener)
    activeObservers--
    if (activeObservers === 0 && observer !== null) {
      observer.disconnect()
      observer = null
      cachedTheme = null
    }
  }
}

const readTheme = () => {
  if (cachedTheme === null) {
    cachedTheme = JSON.stringify(currentTheme())
  }
  return cachedTheme
}

export const useArtifactTheme = () => useSyncExternalStore(onThemeChange, readTheme)

const shareTheme = () => {
  callPromise("artifacts.setTheme", currentTheme()).catch(() => undefined)
}

export function useShareArtifactTheme() {
  useEffect(() => {
    shareTheme()
    return onThemeChange(shareTheme)
  }, [])
}
