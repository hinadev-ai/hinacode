import type { FsFileContent } from "@shared/domain.ts"
import { safeFileName } from "@shared/fileTransfer.ts"
import { sha256 } from "@noble/hashes/sha2.js"
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js"
import { randomUUID } from "expo-crypto"
import { Directory, File, Paths } from "expo-file-system"
import { copy } from "./copy"
import { evictions, fileText, TEXT_LIMIT_BYTES } from "./file-cache"
import { HEAD_BYTES, startsWithHead } from "./file-download"

const SPARE_BYTES = 50 * 1024 * 1024

export interface FileKey {
  readonly server: string
  readonly id: string
  readonly name: string
}

export interface LocalFile {
  readonly uri: string
  readonly size: number
}

export interface FileWriter {
  readonly append: (base64: string) => Promise<void>
  readonly finish: () => LocalFile
  readonly discard: () => void
}

const serverFolder = (server: string) => new Directory(Paths.cache, "files", encodeURIComponent(server))

const folderOf = ({ server, id }: FileKey) => new Directory(serverFolder(server), bytesToHex(sha256(utf8ToBytes(id))))

const localFile = (file: File): LocalFile => ({ uri: file.uri, size: file.size })

const foldersIn = (folder: Directory) =>
  folder.exists ? folder.list().filter((entry): entry is Directory => entry instanceof Directory) : []

function cachedFolders() {
  return foldersIn(new Directory(Paths.cache, "files"))
    .flatMap(foldersIn)
    .map((folder) => {
      const files = foldersIn(folder)
        .flatMap((version) => version.list())
        .filter((entry): entry is File => entry instanceof File)
      return {
        folder,
        size: files.reduce((sum, file) => sum + file.size, 0),
        savedAt: Math.max(0, ...files.map((file) => file.modificationTime ?? 0)),
      }
    })
}

export function findFile(key: FileKey): LocalFile | null {
  const [version] = foldersIn(folderOf(key))
  if (version === undefined) return null
  const file = new File(version, safeFileName(key.name))
  return file.exists ? localFile(file) : null
}

async function readStart({ uri }: LocalFile, length: number) {
  const handle = new File(uri).open()
  try {
    return await handle.readBytes(length)
  } finally {
    handle.close()
  }
}

export const startsLike = async (file: LocalFile, base64: string) =>
  startsWithHead(await readStart(file, HEAD_BYTES), base64)

export const readText = async (file: LocalFile): Promise<FsFileContent> =>
  fileText(await readStart(file, TEXT_LIMIT_BYTES), file.size)

const writing = new Set<string>()

export function writeFile(key: FileKey, size: number): FileWriter {
  const downloads = new Directory(Paths.cache, "file-downloads")
  downloads.create({ intermediates: true, idempotent: true })
  for (const left of downloads.list()) if (!writing.has(left.name)) left.delete()

  // FIXME: On iOS a write that finds the disk full raises an exception JavaScript cannot catch, which ends the app.
  if (Paths.availableDiskSpace < size + SPARE_BYTES) throw new Error(copy("mobile_files_no_space", { name: key.name }))

  const partial = new File(downloads, randomUUID())
  writing.add(partial.name)
  partial.create()
  const discard = () => {
    writing.delete(partial.name)
    if (partial.exists) partial.delete()
  }
  return {
    append: (base64) => partial.write(base64, { encoding: "base64", append: true }),
    finish: () => {
      const folder = folderOf(key)
      if (folder.exists) folder.delete()
      for (const old of evictions(cachedFolders(), partial.size)) old.folder.delete()
      // FIXME: Android keeps decoded images in memory by path, so every download needs a path of its own.
      const version = new Directory(folder, randomUUID())
      version.create({ intermediates: true })
      const saved = new File(version, safeFileName(key.name))
      new File(partial.uri).moveSync(saved)
      discard()
      return localFile(saved)
    },
    discard,
  }
}

export async function clearFiles(server: string) {
  const folder = serverFolder(server)
  if (folder.exists) folder.delete()
}

export async function openInAnotherApp({ uri }: LocalFile, title: string, mimeType: string | undefined) {
  const file = new File(uri)
  if (!(await file.canPreview({ mimeType }))) return false
  await file.preview({ title, mimeType })
  return true
}
