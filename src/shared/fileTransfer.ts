import { Schema } from "effect"

export const MAX_TRANSFER_CHUNK_BYTES = 256 * 1024
export const MAX_TRANSFER_FILE_BYTES = 10 * 1024 ** 3
export const MAX_SHARED_FILE_BYTES = 200 * 1024 ** 2
export const TRANSFER_FOLDER = "HinaCode"

const MAX_NAME_BYTES = 200
const FALLBACK_NAME = "file"
const RESERVED_ON_WINDOWS = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)$/i

const utf8Bytes = (text: string) => new TextEncoder().encode(text).length

const splitName = (name: string) => {
  const dot = name.lastIndexOf(".")
  return dot > 0 ? { stem: name.slice(0, dot), extension: name.slice(dot) } : { stem: name, extension: "" }
}

const clipped = (text: string, bytes: number) => {
  let kept = ""
  let used = 0
  for (const character of text) {
    used += utf8Bytes(character)
    if (used > bytes) break
    kept += character
  }
  return kept
}

export const safeFileName = (untrusted: string): string => {
  const base = untrusted.split(/[\\/]/).at(-1) ?? ""
  const cleaned = base
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, "")
    .replace(/[<>:"|?*]/g, "_")
    .trim()
    .replace(/[. ]+$/, "")
  if (cleaned === "") return FALLBACK_NAME
  const device = cleaned.split(".")[0]!.trimEnd()
  const allowed = RESERVED_ON_WINDOWS.test(device) ? `_${cleaned}` : cleaned
  if (utf8Bytes(allowed) <= MAX_NAME_BYTES) return allowed
  const { stem, extension } = splitName(allowed)
  return utf8Bytes(extension) > MAX_NAME_BYTES / 2
    ? clipped(allowed, MAX_NAME_BYTES)
    : `${clipped(stem, MAX_NAME_BYTES - utf8Bytes(extension))}${extension}`
}

export const numberedName = (name: string, copy: number): string => {
  if (copy === 0) return name
  const { stem, extension } = splitName(name)
  return `${stem} (${copy})${extension}`
}

const TransferId = Schema.String.check(Schema.isMaxLength(64))

export const ReceiveBegin = Schema.Struct({
  name: Schema.String.check(Schema.isMaxLength(4096)),
  size: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  folder: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4096))),
})
export type ReceiveBegin = typeof ReceiveBegin.Type

export const ReceiveChunk = Schema.Struct({
  id: TransferId,
  offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  data: Schema.String.check(Schema.isMaxLength(Math.ceil(MAX_TRANSFER_CHUNK_BYTES / 3) * 4)),
})
export type ReceiveChunk = typeof ReceiveChunk.Type

export const ReceiveEnd = Schema.Struct({
  id: TransferId,
  sha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
})
export type ReceiveEnd = typeof ReceiveEnd.Type

export const ReceiveCancel = Schema.Struct({ id: TransferId })

export const SHARED_FILE_LIMIT = `${MAX_SHARED_FILE_BYTES / 1024 ** 2} MB`

export const SharedFileRef = Schema.Struct({
  threadId: Schema.String,
  messageId: Schema.String,
  callId: Schema.String,
})
export type SharedFileRef = typeof SharedFileRef.Type

export const TransferSource = Schema.Union([
  Schema.Struct({ root: Schema.String, path: Schema.String }),
  Schema.Struct({ path: Schema.String }),
])
export type TransferSource = typeof TransferSource.Type

export const TransferFile = Schema.Struct({
  name: Schema.String,
  size: Schema.NullOr(Schema.Number),
  sent: Schema.Number,
  path: Schema.NullOr(Schema.String),
})
export type TransferFile = typeof TransferFile.Type

export const FileTransfer = Schema.Struct({
  id: Schema.String,
  machine: Schema.Struct({ id: Schema.String, name: Schema.String, self: Schema.Boolean }),
  files: Schema.Array(TransferFile),
  state: Schema.Union([
    Schema.Struct({ status: Schema.Literals(["sending", "done", "cancelled"]) }),
    Schema.Struct({ status: Schema.Literal("failed"), message: Schema.String }),
  ]),
})
export type FileTransfer = typeof FileTransfer.Type

export const TransferRequest = Schema.Struct({
  sources: Schema.Array(TransferSource).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  machine: Schema.NullOr(Schema.String),
})
