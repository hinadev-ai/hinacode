import { type DiffsThemeNames, getResolvedOrResolveTheme, registerCustomTheme } from "@pierre/diffs"
import { readableColor } from "./readableColor.ts"

const MINIMUM_CONTRAST = 7
const registerReadable = (name: string, base: DiffsThemeNames, background?: string) =>
  registerCustomTheme(name, async () => {
    const theme = await getResolvedOrResolveTheme(base)
    const bg = background ?? theme.bg
    return {
      ...theme,
      name,
      bg,
      fg: readableColor(theme.fg, bg, MINIMUM_CONTRAST),
      colors: { ...theme.colors, "editor.background": bg },
      settings: theme.settings.map((rule) =>
        rule.settings.foreground === undefined
          ? rule
          : {
              ...rule,
              settings: { ...rule.settings, foreground: readableColor(rule.settings.foreground, bg, MINIMUM_CONTRAST) },
            },
      ),
    }
  })

registerReadable("code-light", "pierre-light")
registerReadable("code-default", "pierre-dark")
registerReadable("code-catppuccin-mocha", "catppuccin-mocha")
registerReadable("code-catppuccin-latte", "catppuccin-latte")
registerReadable("code-tokyo-night", "tokyo-night")
registerReadable("code-rose-pine", "rose-pine")
registerReadable("code-gruvbox-dark", "gruvbox-dark-medium")
registerReadable("code-github-dark", "github-dark")
registerReadable("code-github-light", "github-light")
registerReadable("code-one-dark-pro", "one-dark-pro")
registerReadable("code-dracula", "dracula")
registerReadable("code-material-theme", "material-theme")
registerReadable("code-pinky", "rose-pine-dawn")
registerReadable("code-hina-light", "vitesse-light", "#f7f7f2")
registerReadable("code-hina-dark", "vitesse-dark", "#162626")
