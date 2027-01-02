import type { DiffsThemeNames } from "@pierre/diffs"
import { Effect } from "effect"
import { Atom } from "effect/reactivity"
import { useSyncExternalStore } from "react"
import type { Appearance, ThemeId } from "../../shared/domain.ts"
import { m } from "../paraglide/messages.js"

interface Theme {
  readonly label: () => string
  readonly scheme: "dark" | "light" | "system"
  readonly codeTheme?: DiffsThemeNames
}

export const themes: Record<ThemeId, Theme> = {
  system: { label: m.theme_system, scheme: "system" },
  light: { label: m.theme_light, scheme: "light", codeTheme: "code-light" },
  default: { label: m.theme_default, scheme: "dark", codeTheme: "code-default" },
  "catppuccin-mocha": { label: () => "Catppuccin Mocha", scheme: "dark", codeTheme: "code-catppuccin-mocha" },
  "catppuccin-latte": { label: () => "Catppuccin Latte", scheme: "light", codeTheme: "code-catppuccin-latte" },
  "tokyo-night": { label: () => "Tokyo Night", scheme: "dark", codeTheme: "code-tokyo-night" },
  "rose-pine": { label: () => "Rosé Pine", scheme: "dark", codeTheme: "code-rose-pine" },
  "gruvbox-dark": { label: () => "Gruvbox Dark", scheme: "dark", codeTheme: "code-gruvbox-dark" },
  "github-dark": { label: () => "GitHub Dark", scheme: "dark", codeTheme: "code-github-dark" },
  "github-light": { label: () => "GitHub Light", scheme: "light", codeTheme: "code-github-light" },
  "one-dark-pro": { label: () => "One Dark Pro", scheme: "dark", codeTheme: "code-one-dark-pro" },
  dracula: { label: () => "Dracula", scheme: "dark", codeTheme: "code-dracula" },
  "material-theme": { label: () => "Material Theme", scheme: "dark", codeTheme: "code-material-theme" },
  pinky: { label: () => "Pinky", scheme: "light", codeTheme: "code-pinky" },
  "hina-light": { label: m.theme_hina_light, scheme: "light", codeTheme: "code-hina-light" },
  "hina-dark": { label: m.theme_hina_dark, scheme: "dark", codeTheme: "code-hina-dark" },
}

const systemAppearance = window.matchMedia("(prefers-color-scheme: dark)")
const appearanceListeners = new Set<() => void>()
systemAppearance.addEventListener("change", () => {
  for (const listener of appearanceListeners) listener()
})

const subscribeAppearance = (listener: () => void) => {
  appearanceListeners.add(listener)
  return () => {
    appearanceListeners.delete(listener)
  }
}

const resolveTheme = (theme: ThemeId): ThemeId => {
  if (theme !== "system") return theme
  return systemAppearance.matches ? "hina-dark" : "hina-light"
}

const resolveScheme = (theme: ThemeId): "dark" | "light" =>
  themes[resolveTheme(theme)].scheme === "dark" ? "dark" : "light"

export function useTheme(theme: ThemeId) {
  const id = useSyncExternalStore(subscribeAppearance, () => resolveTheme(theme))
  return { ...themes[id], id, scheme: resolveScheme(id) }
}

const fontFamily = (name: string | null) => (name === null ? "" : JSON.stringify(name))

export const isNeutralTheme = (theme: ThemeId) => theme === "default" || theme === "light"

export function applyAppearance(
  { theme, fontSize, uiFont, monoFont, contrast }: Appearance,
  resolved: ThemeId = resolveTheme(theme),
) {
  const root = document.documentElement
  const scheme = resolveScheme(resolved)
  root.classList.toggle("dark", scheme === "dark")
  root.style.colorScheme = scheme
  if (isNeutralTheme(resolved)) delete root.dataset.theme
  else root.dataset.theme = resolved
  root.style.fontSize = `${fontSize}px`
  root.style.setProperty("--ui-font", fontFamily(uiFont))
  root.style.setProperty("--mono-font", fontFamily(monoFont))
  applyContrast(contrast)
}

export function applyContrast(contrast: number) {
  document.documentElement.style.setProperty("--contrast", String(contrast / 100))
}

declare global {
  interface Window {
    queryLocalFonts(): Promise<ReadonlyArray<{ readonly family: string }>>
  }
}

interface InstalledFonts {
  readonly all: ReadonlyArray<string>
  readonly monospace: ReadonlyArray<string>
}

async function listInstalledFonts(): Promise<InstalledFonts> {
  const faces = await window.queryLocalFonts()
  const all = [...new Set(faces.map((face) => face.family))].toSorted((a, b) => a.localeCompare(b))
  const context = new OffscreenCanvas(1, 1).getContext("2d")
  if (!context) return { all, monospace: [] }
  const isMonospace = (family: string) => {
    context.font = `16px ${JSON.stringify(family)}`
    return context.measureText("iiiiii").width === context.measureText("MMMMMM").width
  }
  return { all, monospace: all.filter(isMonospace) }
}

export const installedFontsAtom = Atom.make(Effect.tryPromise(listInstalledFonts)).pipe(Atom.keepAlive)
