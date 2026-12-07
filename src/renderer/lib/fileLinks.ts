export interface FileLink {
  readonly path: string
  readonly line: number | null
}

const SCHEME = /^[a-z][a-z\d+.-]*:/i
const LINE_SUFFIX = /:(\d+)(?::\d+)?$/
const LINE_ANCHOR = /^L(\d+)/

const decode = (text: string) => {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

const splitTarget = (href: string) => {
  if (/^file:/i.test(href)) {
    const url = URL.parse(href)
    return url === null ? null : { path: decode(url.pathname), anchor: url.hash.slice(1) }
  }
  const hash = href.indexOf("#")
  return hash === -1
    ? { path: decode(href), anchor: "" }
    : { path: decode(href.slice(0, hash)), anchor: href.slice(hash + 1) }
}

const relativeTo = (path: string, folder: string) => {
  if (!path.startsWith("/")) return path
  const root = `${folder.replace(/\/+$/, "")}/`
  return path.startsWith(root) ? path.slice(root.length) : null
}

export const parseFileLink = (href: string, folder: string): FileLink | null => {
  const target = splitTarget(href)
  if (target === null) return null
  const suffix = LINE_SUFFIX.exec(target.path)
  const path = suffix === null ? target.path : target.path.slice(0, suffix.index)
  if (SCHEME.test(path)) return null
  const relative = relativeTo(path, folder)
  if (relative === null) return null
  const segments = relative.split("/").filter((segment) => segment !== "" && segment !== ".")
  if (segments.length === 0 || segments.includes("..")) return null
  const line = suffix?.[1] ?? LINE_ANCHOR.exec(target.anchor)?.[1]
  return { path: segments.join("/"), line: line === undefined ? null : Number(line) }
}
