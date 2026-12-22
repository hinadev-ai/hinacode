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
