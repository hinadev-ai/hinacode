import { constants } from "node:fs"
import { type FileHandle, open, readlink, realpath, stat } from "node:fs/promises"
import { Readable } from "node:stream"
import { rangedResponse } from "@hinacode/artifacts"

const READ_ONLY = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)

const isStillAt = async (file: FileHandle, path: string) => {
  const opened = await file.stat({ bigint: true })
  if (!opened.isFile()) return false
  if (process.platform === "linux") return (await readlink(`/proc/self/fd/${file.fd}`)) === path
  if ((await realpath(path)) !== path) return false
  const current = await stat(path, { bigint: true })
  return current.dev === opened.dev && current.ino === opened.ino
}

export const openChecked = async (realPath: string): Promise<FileHandle | null> => {
  const file = await open(realPath, READ_ONLY).catch(() => null)
  if (file === null) return null
  if (await isStillAt(file, realPath).catch(() => false)) return file
  await file.close()
  return null
}

export const diskResponse = async (request: Request, realPath: string, type: string) => {
  const file = await openChecked(realPath)
  if (file === null) return new Response(null, { status: 404 })
  const { size } = await file.stat()
  let streaming = false
  const response = rangedResponse(request, size, type, (start, end) => {
    if (size === 0 || request.method === "HEAD") return ""
    streaming = true
    return Readable.toWeb(file.createReadStream({ start, end })) as BodyInit
  })
  if (!streaming) await file.close()
  return response
}
