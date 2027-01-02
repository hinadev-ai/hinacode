import { safeFileName } from "@shared/fileTransfer.ts"

export type FileKind = "image" | "svg" | "video" | "markdown" | "text" | "document" | "blocked"

export type FileIcon =
  | "Folder"
  | "FileCode"
  | "Image"
  | "FileVideo"
  | "Markdown"
  | "FileText"
  | "File"

const images = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif", "heic", "heif"])
const videos = new Set(["mp4", "m4v", "mov", "webm"])
const markdown = new Set(["md", "mdx", "markdown"])
const code = new Set(
  (
    "ts tsx mts cts js jsx mjs cjs json jsonc py rb go rs java kt kts swift c h cc cpp hpp cs m mm php sh bash zsh " +
    "fish css scss sass less html htm xml vue svelte astro sql yaml yml toml lua zig ex exs erl hs ml dart scala r " +
    "pl tf nix graphql gql proto tla cfg ini"
  ).split(" "),
)
const text = new Set(["txt", "log", "csv", "tsv", "rst", "adoc", "org", "env", "lock", "gitignore", "gitattributes"])
const webPages = new Set(["html", "htm", "xhtml", "xht", "shtml", "mht", "mhtml", "webarchive", "svg", "svgz"])
const webPageTypes = new Set(["text/html", "application/xhtml+xml", "image/svg+xml", "multipart/related"])
const androidPackages = new Set(["apk", "apks", "apkm", "xapk", "aab"])
const documentTypes = new Map([
  ["pdf", "application/pdf"],
  ["doc", "application/msword"],
  ["docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ["xls", "application/vnd.ms-excel"],
  ["xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ["ppt", "application/vnd.ms-powerpoint"],
  ["pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  ["odt", "application/vnd.oasis.opendocument.text"],
  ["ods", "application/vnd.oasis.opendocument.spreadsheet"],
  ["odp", "application/vnd.oasis.opendocument.presentation"],
  ["pages", "application/vnd.apple.pages"],
  ["numbers", "application/vnd.apple.numbers"],
  ["key", "application/vnd.apple.keynote"],
  ["rtf", "application/rtf"],
  ["epub", "application/epub+zip"],
  ["zip", "application/zip"],
  ["gz", "application/gzip"],
  ["tgz", "application/gzip"],
  ["tar", "application/x-tar"],
  ["7z", "application/x-7z-compressed"],
  ["rar", "application/vnd.rar"],
  ["mp3", "audio/mpeg"],
  ["m4a", "audio/mp4"],
  ["aac", "audio/aac"],
  ["wav", "audio/x-wav"],
  ["ogg", "audio/ogg"],
  ["opus", "audio/ogg"],
  ["flac", "audio/flac"],
  ["mkv", "video/x-matroska"],
  ["avi", "video/x-msvideo"],
  ["tif", "image/tiff"],
  ["tiff", "image/tiff"],
])
const textNames = new Set(["license", "licence", "readme", "changelog", "authors", "notice", "copying", "makefile"])

export const basename = (path: string) => path.slice(path.lastIndexOf("/") + 1)

export const dirname = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")))

export function extension(path: string): string {
  const name = basename(path)
  const dot = name.lastIndexOf(".")
  return dot === -1 ? "" : name.slice(dot + 1).toLowerCase()
}

const typeOf = (mime: string | undefined) => mime?.split(";")[0]!.trim().toLowerCase() ?? ""

const savedExtension = (path: string) => extension(safeFileName(path))

// FIXME: Android reads the extension of a file it opens as if the path were a URL, so `app.apk#1` is an app package to it.
const hasExtension = (path: string, extensions: ReadonlySet<string>) =>
  safeFileName(path)
    .split("#")
    .some((part) => extensions.has(extension(part)))

export const isWebPage = (path: string, mime?: string) =>
  hasExtension(path, webPages) || webPageTypes.has(typeOf(mime))

function kindOfType(type: string): FileKind {
  if (type.startsWith("image/")) return "image"
  if (type.startsWith("video/")) return "video"
  if (type.startsWith("audio/") || [...documentTypes.values()].includes(type)) return "document"
  return "text"
}

export function fileKind(path: string, mime?: string): FileKind {
  const ext = savedExtension(path)
  const type = typeOf(mime)
  if (hasExtension(path, androidPackages) || type === "application/vnd.android.package-archive") return "blocked"
  if (ext === "svg" || type === "image/svg+xml") return "svg"
  if (isWebPage(path, mime)) return "text"
  if (images.has(ext)) return "image"
  if (videos.has(ext)) return "video"
  if (markdown.has(ext)) return "markdown"
  // FIXME: `.key` is a Keynote document or a text key such as server.key. The text viewer hands binary files to another app.
  if (documentTypes.has(ext) && ext !== "key") return "document"
  if (code.has(ext) || text.has(ext)) return "text"
  return kindOfType(type)
}

export function previewMime(path: string, mime?: string): string | undefined {
  const known = documentTypes.get(savedExtension(path))
  if (known !== undefined) return known
  const type = typeOf(mime)
  return type === "" || type === "application/octet-stream" ? undefined : type
}

export function entryIcon(path: string, kind: "file" | "dir" | "symlink"): FileIcon {
  if (kind === "dir") return "Folder"
  const ext = extension(path)
  if (images.has(ext) || ext === "svg") return "Image"
  if (videos.has(ext)) return "FileVideo"
  if (markdown.has(ext)) return "Markdown"
  if (code.has(ext)) return "FileCode"
  if (text.has(ext) || textNames.has(basename(path).toLowerCase())) return "FileText"
  return "File"
}

const viewBoxPattern = /viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i

export function svgAspectRatio(xml: string): number | null {
  const tag = /<svg\b[^>]*>/i.exec(xml)?.[0]
  if (tag === undefined) return null
  const viewBox = viewBoxPattern.exec(tag)
  const width = viewBox === null ? attribute(tag, "width") : Number(viewBox[1])
  const height = viewBox === null ? attribute(tag, "height") : Number(viewBox[2])
  return width > 0 && height > 0 ? width / height : null
}

const attribute = (tag: string, name: string) => {
  const match = new RegExp(`\\s${name}\\s*=\\s*["']([\\d.]+)(px)?["']`, "i").exec(tag)
  return match === null ? NaN : Number(match[1])
}
