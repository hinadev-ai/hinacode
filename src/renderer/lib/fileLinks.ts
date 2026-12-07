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
    if (url === null || (url.hostname !== "" && url.hostname !== "localhost")) return null
    return { path: decode(url.pathname), anchor: url.hash.slice(1) }
  }
  const hash = href.indexOf("#")
  return hash === -1
    ? { path: decode(href), anchor: "" }
    : { path: decode(href.slice(0, hash)), anchor: href.slice(hash + 1) }
}

export const fileInFolder = (path: string, folder: string) => {
  const root = `${folder.replace(/\/+$/, "")}/`
  if (path.startsWith("/") && !path.startsWith(root)) return null
  const relative = path.startsWith("/") ? path.slice(root.length) : path
  const segments = relative.split("/").filter((segment) => segment !== "" && segment !== ".")
  return segments.length === 0 || segments.includes("..") ? null : segments.join("/")
}

export const parseFileLink = (href: string, folder: string): FileLink | null => {
  const target = splitTarget(href)
  if (target === null || target.path.endsWith("/")) return null
  const suffix = LINE_SUFFIX.exec(target.path)
  const path = suffix === null ? target.path : target.path.slice(0, suffix.index)
  if (SCHEME.test(path)) return null
  const inFolder = fileInFolder(path, folder)
  if (inFolder === null) return null
  const line = suffix?.[1] ?? LINE_ANCHOR.exec(target.anchor)?.[1]
  return { path: inFolder, line: line === undefined ? null : Number(line) }
}
