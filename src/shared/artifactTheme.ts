import { Option, Schema } from "effect"

export const THEME_TOKENS = [
  "--background",
  "--foreground",
  "--popover",
  "--secondary",
  "--muted",
  "--muted-foreground",
  "--accent",
  "--accent-foreground",
  "--border",
  "--input",
  "--ring",
  "--primary",
  "--primary-foreground",
  "--working",
  "--destructive",
  "--attention",
  "--success",
  "--graph-lane-0",
  "--graph-lane-1",
  "--graph-lane-2",
  "--graph-lane-3",
  "--graph-lane-4",
  "--graph-lane-5",
  "--radius",
] as const

const TokenValue = Schema.String.check(Schema.isPattern(/^[^;{}<>\\]{1,400}$/))

export const ArtifactTheme = Schema.Struct({
  scheme: Schema.Literals(["light", "dark"]),
  tokens: Schema.Record(Schema.Literals(THEME_TOKENS), TokenValue),
})
export type ArtifactTheme = typeof ArtifactTheme.Type

export const FALLBACK_THEMES: Record<"light" | "dark", ArtifactTheme> = {
  light: {
    scheme: "light",
    tokens: {
      "--background": "oklch(1 0 0)",
      "--foreground": "oklch(0.145 0 0)",
      "--popover": "oklch(1 0 0)",
      "--secondary": "oklch(0.945 0 0)",
      "--muted": "oklch(0.945 0 0)",
      "--muted-foreground": "oklch(0.475 0 0)",
      "--accent": "oklch(0.915 0 0)",
      "--accent-foreground": "oklch(0.145 0 0)",
      "--border": "oklch(0.145 0 0 / 18%)",
      "--input": "oklch(0.145 0 0 / 64%)",
      "--ring": "oklch(0.25 0 0)",
      "--primary": "oklch(0.205 0 0)",
      "--primary-foreground": "oklch(0.985 0 0)",
      "--working": "oklch(0.541 0.247 293.009)",
      "--destructive": "oklch(0.52 0.215 27.325)",
      "--attention": "oklch(0.473 0.137 46.201)",
      "--success": "oklch(0.508 0.118 165.612)",
      "--graph-lane-0": "oklch(0.55 0 0)",
      "--graph-lane-1": "oklch(0.55 0.13 250)",
      "--graph-lane-2": "oklch(0.56 0.11 175)",
      "--graph-lane-3": "oklch(0.58 0.14 55)",
      "--graph-lane-4": "oklch(0.55 0.15 350)",
      "--graph-lane-5": "oklch(0.56 0.12 130)",
      "--radius": "0.625rem",
    },
  },
  dark: {
    scheme: "dark",
    tokens: {
      "--background": "oklch(0.145 0 0)",
      "--foreground": "oklch(0.92 0 0)",
      "--popover": "oklch(0.235 0 0)",
      "--secondary": "oklch(0.29 0 0)",
      "--muted": "oklch(0.29 0 0)",
      "--muted-foreground": "oklch(0.71 0 0)",
      "--accent": "oklch(0.304 0 0)",
      "--accent-foreground": "oklch(0.92 0 0)",
      "--border": "oklch(0.92 0 0 / 16%)",
      "--input": "oklch(0.92 0 0 / 48%)",
      "--ring": "oklch(0.8 0 0)",
      "--primary": "oklch(0.922 0 0)",
      "--primary-foreground": "oklch(0.205 0 0)",
      "--working": "oklch(0.702 0.183 293.541)",
      "--destructive": "oklch(0.73 0.17 22.216)",
      "--attention": "oklch(0.828 0.189 84.429)",
      "--success": "oklch(0.765 0.177 163.223)",
      "--graph-lane-0": "oklch(0.6 0 0)",
      "--graph-lane-1": "oklch(0.7 0.12 250)",
      "--graph-lane-2": "oklch(0.72 0.1 175)",
      "--graph-lane-3": "oklch(0.75 0.12 65)",
      "--graph-lane-4": "oklch(0.7 0.13 350)",
      "--graph-lane-5": "oklch(0.74 0.12 130)",
      "--radius": "0.625rem",
    },
  },
}

const decodeTheme = Schema.decodeUnknownOption(Schema.fromJsonString(ArtifactTheme))

export const parseArtifactTheme = (json: string | null) =>
  json === null ? undefined : Option.getOrUndefined(decodeTheme(json))

const BASE = [
  ":where(*,*::before,*::after){box-sizing:border-box}",
  ":where(html){background:var(--background);color:var(--foreground);font-family:system-ui,-apple-system,sans-serif;line-height:1.5;-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}",
  ":where(body){margin:0}",
  ":where(img,svg,video,canvas){max-width:100%}",
  ":where(code,pre,kbd,samp){font-family:ui-monospace,SFMono-Regular,Menlo,monospace}",
  ":where(button,input,select,textarea){font:inherit;color:inherit}",
  "::-webkit-scrollbar{width:8px;height:8px}",
  "::-webkit-scrollbar-track,::-webkit-scrollbar-corner{background:transparent}",
  "::-webkit-scrollbar-thumb{border:2px solid transparent;border-radius:9999px;background:var(--input) padding-box}",
].join("")

export const artifactThemeStyle = ({ scheme, tokens }: ArtifactTheme) =>
  `:root{color-scheme:${scheme};${Object.entries(tokens)
    .map(([name, value]) => `${name}:${value};`)
    .join("")}}${BASE}`

const HEAD_SCAN = /<!--[\s\S]*?(?:-->|$)|<head(?:\s[^>]*)?>|<(?:body|script|style)(?=[\s>/])/gi
const DOCTYPE = /^\s*<!doctype[^>]*>/i

const headStartOffset = (html: string) => {
  HEAD_SCAN.lastIndex = 0
  for (let match = HEAD_SCAN.exec(html); match !== null; match = HEAD_SCAN.exec(html)) {
    const token = match[0]
    if (token.startsWith("<!--")) continue
    if (/^<head(?:\s|>)/i.test(token)) return match.index + token.length
    return null
  }
  return null
}

export const insertAtHeadStart = (html: string, snippet: string) => {
  const head = headStartOffset(html)
  if (head !== null) return html.slice(0, head) + snippet + html.slice(head)
  const doctype = DOCTYPE.exec(html)
  if (doctype === null) return snippet + html
  const at = doctype.index + doctype[0].length
  return html.slice(0, at) + snippet + html.slice(at)
}

export const injectArtifactTheme = (html: string, theme: ArtifactTheme) =>
  insertAtHeadStart(html, `<style id="hinacode-theme">${artifactThemeStyle(theme)}</style>`)

export const ARTIFACT_THEME_GUIDE = `HinaCode sets its theme on :root and paints html with --background, --foreground and a system font. Tokens: ${THEME_TOKENS.join(", ")}. --working is the brand accent, --attention a warning, and --graph-lane-1 to 5 are chart series. Color everything through these, for example --accent: var(--working) or color-mix(in oklab, var(--success) 15%, var(--background)). No literal colors and no prefers-color-scheme blocks: the app theme can differ from the OS.`
