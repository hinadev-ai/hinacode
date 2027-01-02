export type SourceKind = "inline" | "file" | "remote"

const INLINE_IMAGE = /^data:image\/(?:png|jpeg|webp|gif);base64,[\w+/=]+$/
const HAS_SCHEME = /^[a-z][a-z\d+.-]+:/i
const MAX_SOURCE_CHARS = 2_048

const hasControlCharacter = (text: string) => [...text].some((char) => char < " " || char === "\u007F")

export const remoteHost = (source: string): string | null => {
  const url = /^https:\/\//i.test(source) ? URL.parse(source) : null
  return url?.protocol === "https:" && url.port === "" && url.username === "" && url.password === "" ? url.host : null
}

export const sourceKind = (source: string): SourceKind | null => {
  if (INLINE_IMAGE.test(source)) return "inline"
  if (source.trim() === "" || source.length > MAX_SOURCE_CHARS || hasControlCharacter(source)) return null
  if (remoteHost(source) !== null) return "remote"
  if (/^artifact:[^/]/.test(source)) return "file"
  return HAS_SCHEME.test(source) || /^[\\/]{2}/.test(source) ? null : "file"
}
