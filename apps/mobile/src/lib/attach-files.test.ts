import type { Attachment } from "@shared/domain.ts"
import { beforeEach, expect, it, vi } from "vitest"

const disk = vi.hoisted(() => new Map<string, string>())
const picked = vi.hoisted(() => new Map<string, { size: number; base64: string; reads: number }>())
const stage = vi.hoisted(() => vi.fn())
const shrunk = vi.hoisted(() => vi.fn())

vi.mock("@/lib/storage", () => ({
  documentStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  flushDocumentStorage: () => {},
}))
vi.mock("@/lib/draft-file-store", () => ({
  keepsDraftFiles: true,
  saveDraftFile: async ({ id }: { id: string }, base64: string) => void disk.set(id, base64),
  readDraftFile: async ({ id }: { id: string }) => disk.get(id),
  deleteDraftFiles: (files: readonly { id: string }[]) => files.forEach(({ id }) => disk.delete(id)),
}))
vi.mock("expo-file-system", () => ({
  File: class {
    readonly uri: string
    constructor(uri: string) {
      this.uri = uri
    }
    get size() {
      return picked.get(this.uri)!.size
    }
    async base64() {
      const file = picked.get(this.uri)!
      file.reads++
      return file.base64
    }
  },
}))
vi.mock("expo-document-picker", () => ({}))
vi.mock("expo-image-picker", () => ({}))
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }))
vi.mock("@/lib/stage-images", () => ({ imageDataUrl: shrunk }))
vi.mock("@/lib/connection", () => ({
  call: stage,
  RpcError: class extends Error {
    readonly tag: string
    constructor(tag: string, message: string) {
      super(message)
      this.tag = tag
    }
  },
}))

const { attachFiles, messageFiles, uploadFile, uploadMime } = await import("./attach-files")
const { useDrafts } = await import("@/stores/drafts")
const { RpcError } = await import("@/lib/connection")

const MB = 1024 * 1024
const source = (name: string, size: number, mimeType = "application/octet-stream") => {
  picked.set(name, { size, base64: btoa("x".repeat(Math.min(size, 9))), reads: 0 })
  return { uri: name, name, size, mimeType }
}
const staged = (id: string) => ({ id, name: id, path: `/staged/${id}`, mime: "x/y", kind: "file", bytes: 1 }) as Attachment
const files = () => useDrafts.getState().files.t1 ?? []

beforeEach(() => {
  disk.clear()
  picked.clear()
  stage.mockReset()
  shrunk.mockReset()
  useDrafts.setState({ byThreadId: {}, files: {}, workspaces: {} })
})

it("refuses a file over the limit without reading it, and still attaches the others", async () => {
  stage.mockResolvedValue(staged("s1"))
  const big = source("big.bin", 5 * MB + 1)

  const problem = await attachFiles("t1", [big, source("fits.bin", 5 * MB)], false)

  expect(problem).toContain("big.bin")
  expect(problem).toMatch(/5\s?MB/)
  expect(picked.get("big.bin")!.reads).toBe(0)
  expect(files().map(({ name }) => name)).toEqual(["fits.bin"])
})

it("measures a file whose provider does not report a size", async () => {
  const unknown = { ...source("cloud.bin", 6 * MB), size: undefined }
  expect(await attachFiles("t1", [unknown], false)).toContain("cloud.bin")
  expect(picked.get("cloud.bin")!.reads).toBe(0)
})

it("sends an image chosen as a file through the photo path, whatever its size", async () => {
  shrunk.mockResolvedValue({ name: "shore.jpg", dataUrl: "data:image/jpeg;base64,YWJj" })
  stage.mockResolvedValue(staged("s1"))

  expect(await attachFiles("t1", [source("shore.heic", 12 * MB, "image/heic")], false)).toBeNull()

  expect(files()[0]).toMatchObject({ name: "shore.jpg", mime: "image/jpeg", bytes: 3 })
  expect(stage).toHaveBeenCalledWith("attachments.stage", {
    threadId: "t1",
    source: { name: "shore.jpg", dataUrl: "data:image/jpeg;base64,YWJj" },
  })
})

it("keeps a refused upload with its retry, which can then succeed", async () => {
  stage.mockRejectedValueOnce(new RpcError("AttachmentError", "disk full"))
  await attachFiles("t1", [source("a.pdf", 9)], false)
  expect(files()[0]).toMatchObject({ upload: "failed", attachment: null })

  stage.mockResolvedValueOnce(staged("s1"))
  await uploadFile("t1", files()[0]!)

  expect(files()[0]).toMatchObject({ upload: null, attachment: { id: "s1" } })
})

it("holds a file when the connection drops, and sends it with the message", async () => {
  stage.mockRejectedValue(new RpcError("Timeout", "gone"))
  await attachFiles("t1", [source("a.pdf", 9)], false)

  expect(files()[0]).toMatchObject({ upload: null, attachment: null })
  expect(await messageFiles(files())).toEqual({
    attachments: [],
    files: [{ name: "a.pdf", dataUrl: `data:application/pdf;base64,${btoa("x".repeat(9))}` }],
  })
})

it("sends staged files by reference and held ones by content", async () => {
  stage.mockResolvedValueOnce(staged("s1"))
  await attachFiles("t1", [source("a.pdf", 9)], false)
  await attachFiles("t1", [source("b.zip", 9)], true)

  const message = await messageFiles(files())

  expect(message.attachments).toEqual([staged("s1")])
  expect(message.files.map(({ name }) => name)).toEqual(["b.zip"])
  expect(stage).toHaveBeenCalledTimes(1)
})

it("caps what waits for a connection at 10 MB", async () => {
  const fits = [source("a.bin", 5 * MB), source("b.bin", 5 * MB)]
  for (const { name } of fits) picked.get(name)!.base64 = "A".repeat(((5 * MB) / 3) * 4)
  expect(await attachFiles("t1", fits, true)).toBeNull()

  expect(await attachFiles("t1", [source("c.txt", 9)], true)).not.toBeNull()
  expect(files()).toHaveLength(2)
})

it("does not bring back a file removed while it uploads", async () => {
  let finish: ((attachment: Attachment) => void) | undefined
  stage.mockReturnValue(new Promise<Attachment>((resolve) => (finish = resolve)))
  const attaching = attachFiles("t1", [source("a.pdf", 9)], false)
  await vi.waitFor(() => expect(stage).toHaveBeenCalled())

  useDrafts.getState().removeFile("t1", files()[0]!.id)
  finish?.(staged("s1"))
  await attaching

  expect(files()).toEqual([])
  expect(disk.size).toBe(0)
})

it.each([
  ["tide.ts", "video/mp2t", "text/plain"],
  ["notes.md", "application/octet-stream", "text/markdown"],
  ["gauge.svg", undefined, "image/svg+xml"],
  ["report.pdf", undefined, "application/pdf"],
  ["clip.mp4", "video/mp4", "video/mp4"],
  ["data.unknown", undefined, "application/octet-stream"],
  ["odd.unknown", "not a type, at all", "application/octet-stream"],
])("sends %s reported as %s as %s", (name, reported, sent) => {
  expect(uploadMime(name, reported)).toBe(sent)
})
