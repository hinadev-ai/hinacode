import type { FsFileContent } from "@shared/domain.ts"
import { fileText, TEXT_LIMIT_BYTES } from "./file-cache"
import { HEAD_BYTES, startsWithHead } from "./file-download"
import type { FileKey, FileWriter, LocalFile } from "./file-store"

export const findFile = (_key: FileKey): LocalFile | null => null

const readStart = async ({ uri }: LocalFile, length: number) => {
  const blob = await (await fetch(uri)).blob()
  return new Uint8Array(await blob.slice(0, length).arrayBuffer())
}

export const startsLike = async (file: LocalFile, base64: string) =>
  startsWithHead(await readStart(file, HEAD_BYTES), base64)

export const readText = async (file: LocalFile): Promise<FsFileContent> =>
  fileText(await readStart(file, TEXT_LIMIT_BYTES), file.size)

let lastUri: string | null = null

export function writeFile(_key: FileKey, _size: number): FileWriter {
  const chunks: Uint8Array<ArrayBuffer>[] = []
  return {
    append: async (base64) => void chunks.push(Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))),
    finish: () => {
      const blob = new Blob(chunks)
      if (lastUri !== null) URL.revokeObjectURL(lastUri)
      lastUri = URL.createObjectURL(blob)
      return { uri: lastUri, size: blob.size }
    },
    discard: () => void chunks.splice(0),
  }
}

export const clearFiles = async (_server: string) => {}

export const openInAnotherApp = async (_file: LocalFile, _title: string, _mimeType: string | undefined) => false
