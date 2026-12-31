import { type DiffsThemeNames, getResolvedOrResolveTheme, registerCustomTheme } from "@pierre/diffs"
import { blend, clampChroma, converter, formatHex, wcagContrast } from "culori"

const MINIMUM_CONTRAST = 7
const LIGHTNESS_STEP = 0.01

const toOklch = converter("oklch")

const readable = (color: string, background: string, scheme: "dark" | "light"): string => {
  const flat = toOklch(blend([background, color]))
  const step = scheme === "dark" ? LIGHTNESS_STEP : -LIGHTNESS_STEP
  let { l } = flat
  let result = formatHex(flat)
  while (wcagContrast(result, background) < MINIMUM_CONTRAST && l > 0 && l < 1) {
    l += step
    result = formatHex(clampChroma({ ...flat, l }, "oklch"))
  }
  return result
}

const registerReadable = (name: string, base: DiffsThemeNames, scheme: "dark" | "light", background?: string) =>
  registerCustomTheme(name, async () => {
    const theme = await getResolvedOrResolveTheme(base)
    const bg = background ?? theme.bg
    return {
      ...theme,
      name,
      bg,
      fg: readable(theme.fg, bg, scheme),
      colors: { ...theme.colors, "editor.background": bg },
      settings: theme.settings.map((rule) =>
        rule.settings.foreground === undefined
          ? rule
          : { ...rule, settings: { ...rule.settings, foreground: readable(rule.settings.foreground, bg, scheme) } },
      ),
    }
  })

registerReadable("code-light", "pierre-light", "light")
registerReadable("code-default", "pierre-dark", "dark")
registerReadable("code-catppuccin-mocha", "catppuccin-mocha", "dark")
registerReadable("code-catppuccin-latte", "catppuccin-latte", "light")
registerReadable("code-tokyo-night", "tokyo-night", "dark")
registerReadable("code-rose-pine", "rose-pine", "dark")
registerReadable("code-gruvbox-dark", "gruvbox-dark-medium", "dark")
registerReadable("code-github-dark", "github-dark", "dark")
registerReadable("code-github-light", "github-light", "light")
registerReadable("code-one-dark-pro", "one-dark-pro", "dark")
registerReadable("code-dracula", "dracula", "dark")
registerReadable("code-material-theme", "material-theme", "dark")
registerReadable("code-pinky", "rose-pine-dawn", "light")
registerReadable("code-hina-light", "vitesse-light", "light", "#f7f7f2")
registerReadable("code-hina-dark", "vitesse-dark", "dark", "#162626")
