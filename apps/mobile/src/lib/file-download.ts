import { fileBytes } from "@shared/outbox.ts"

export interface FileChunk {
  readonly data: string
  readonly size: number
}

export class FileChangedError extends Error {}

export const CHUNK_BYTES = 1024 * 1024
export const HEAD_BYTES = 48 * 1024
const HEAD_CHARS = (HEAD_BYTES / 3) * 4

const headOf = (base64: string) => base64.slice(0, HEAD_CHARS)

export function startsWithHead(head: Uint8Array, base64: string): boolean {
  const expected = atob(headOf(base64))
  return expected.length === head.length && head.every((byte, index) => byte === expected.charCodeAt(index))
}

export async function downloadChunks({
  read,
  first,
  write,
  onProgress,
  signal,
  chunkBytes = CHUNK_BYTES,
}: {
  read: (offset: number, length: number) => Promise<FileChunk>
  first: FileChunk
  write: (base64: string) => Promise<void>
  onProgress: (received: number, size: number) => void
  signal: AbortSignal
  chunkBytes?: number
}): Promise<void> {
  const { size } = first
  const next = async (offset: number, length: number) => {
    const chunk = await read(offset, length)
    if (signal.aborted) throw new Error("The download was cancelled")
    if (chunk.size !== size) throw new FileChangedError()
    return chunk
  }

  let received = 0
  let chunk = first
  while (received < size) {
    const bytes = fileBytes(chunk.data)
    if (bytes === 0) throw new FileChangedError()
    await write(chunk.data)
    received += bytes
    onProgress(received, size)
    if (received < size) chunk = await next(received, chunkBytes)
  }

  if (chunk === first) return
  const again = await next(0, Math.min(HEAD_BYTES, fileBytes(first.data)))
  const compared = Math.min(headOf(first.data).length, headOf(again.data).length)
  if (first.data.slice(0, compared) !== again.data.slice(0, compared)) throw new FileChangedError()
}
