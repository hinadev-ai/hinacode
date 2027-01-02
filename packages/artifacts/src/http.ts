import parseRange from "range-parser"
import type { ArtifactStore } from "./store.ts"

export const ARTIFACT_HEADERS = {
  "content-security-policy": "sandbox allow-scripts",
  "access-control-allow-origin": "null",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
} as const

export const rangedResponse = (
  request: Request,
  size: number,
  type: string,
  read: (start: number, end: number) => BodyInit,
  extra: Record<string, string> = {},
) => {
  const headers = { "content-type": type, "accept-ranges": "bytes", ...extra }
  const header = request.method === "GET" ? request.headers.get("range") : null
  const ranges = header?.startsWith("bytes=") ? parseRange(size, header, { combine: true }) : -2
  if (ranges === -1)
    return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${size}` } })
  const [range] = ranges === -2 || ranges.type !== "bytes" || ranges.length !== 1 ? [] : ranges
  if (range === undefined) return new Response(read(0, size - 1), { headers })
  return new Response(read(range.start, range.end), {
    status: 206,
    headers: {
      ...headers,
      "content-length": String(range.end - range.start + 1),
      "content-range": `bytes ${range.start}-${range.end}/${size}`,
    },
  })
}

export const fileResponse = (
  request: Request,
  bytes: Uint8Array<ArrayBuffer>,
  type: string,
  extra: Record<string, string> = {},
) => rangedResponse(request, bytes.byteLength, type, (start, end) => bytes.subarray(start, end + 1), extra)

const notFound = () =>
  new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } })

const decodePath = (segments: string[]) => {
  try {
    return segments.map(decodeURIComponent).join("/")
  } catch {
    return null
  }
}

export const handleArtifactRequest = async (store: ArtifactStore, request: Request): Promise<Response> => {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405 })
  const [, id = "", ...segments] = new URL(request.url).pathname.split("/")
  const path = decodePath(segments)
  const artifact = await store.get(id)
  if (path === null || !artifact) return notFound()
  const file = await store.file(id, path === "" ? artifact.entry : path)
  if (!file) return notFound()
  const response = fileResponse(request, file.bytes, file.type, ARTIFACT_HEADERS)
  return request.method === "HEAD" ? new Response(null, response) : response
}
