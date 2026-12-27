import { createReadStream } from "node:fs"
import { stat } from "node:fs/promises"
import { Readable } from "node:stream"
import { rangedResponse } from "@hinacode/artifacts"

export const diskResponse = async (request: Request, path: string, type: string) => {
  const found = await stat(path).catch(() => null)
  if (found === null) return new Response(null, { status: 404 })
  return rangedResponse(request, found.size, type, (start, end) =>
    found.size === 0 ? "" : (Readable.toWeb(createReadStream(path, { start, end })) as BodyInit),
  )
}
