import { describe, expect, it } from "vitest"
import { downloadChunks, FileChangedError, type FileChunk, HEAD_BYTES, startsWithHead } from "./file-download"

const bytesOf = (length: number, seed = 0) => Buffer.from(Array.from({ length }, (_, index) => (index * 7 + seed) % 256))

function desktop(contents: () => Buffer, served: (offset: number, asked: number) => number = (_, asked) => asked) {
  const offsets: number[] = []
  const read = async (offset: number, length: number): Promise<FileChunk> => {
    offsets.push(offset)
    const file = contents()
    return { data: file.subarray(offset, offset + served(offset, length)).toString("base64"), size: file.length }
  }
  return { read, offsets }
}

async function download(read: ReturnType<typeof desktop>["read"], signal = new AbortController().signal) {
  const written: Buffer[] = []
  const progress: number[] = []
  await downloadChunks({
    read,
    first: await read(0, 100),
    chunkBytes: 100,
    write: async (base64) => void written.push(Buffer.from(base64, "base64")),
    onProgress: (received) => progress.push(received),
    signal,
  })
  return { file: Buffer.concat(written), progress }
}

describe("downloadChunks", () => {
  it("puts the chunks together in order", async () => {
    const source = bytesOf(250)
    const { file, progress } = await download(desktop(() => source).read)
    expect(file.equals(source)).toBe(true)
    expect(progress).toEqual([100, 200, 250])
  })

  it("advances by the bytes it got when a desktop ignores the length", async () => {
    const source = bytesOf(1000)
    const { read, offsets } = desktop(
      () => source,
      () => 400,
    )
    expect((await download(read)).file.equals(source)).toBe(true)
    expect(offsets.slice(0, 3)).toEqual([0, 400, 800])
  })

  it("advances by the bytes it got when a desktop sends fewer", async () => {
    const source = bytesOf(250)
    const { read } = desktop(
      () => source,
      () => 30,
    )
    expect((await download(read)).file.equals(source)).toBe(true)
  })

  it("downloads an empty file", async () => {
    expect((await download(desktop(() => Buffer.alloc(0)).read)).file.length).toBe(0)
  })

  it.each([
    ["grew", bytesOf(300)],
    ["shrank", bytesOf(120)],
    ["was rewritten at the same size", bytesOf(250, 1)],
  ])("fails when the file %s midway", async (_, after) => {
    let reads = 0
    const { read } = desktop(() => (reads++ < 2 ? bytesOf(250) : after))
    await expect(download(read)).rejects.toBeInstanceOf(FileChangedError)
  })

  it("stops asking once it is cancelled", async () => {
    const source = bytesOf(1000)
    const controller = new AbortController()
    const { read, offsets } = desktop(() => source)
    const cancelAfterTwo = async (offset: number, length: number) => {
      if (offset === 200) controller.abort()
      return read(offset, length)
    }
    await expect(download(cancelAfterTwo, controller.signal)).rejects.toThrow()
    expect(offsets).toEqual([0, 100, 200])
  })
})

describe("startsWithHead", () => {
  it("compares the start of a cached file with a chunk of any length", () => {
    const file = bytesOf(HEAD_BYTES * 2)
    const head = file.subarray(0, HEAD_BYTES)
    expect(startsWithHead(head, file.toString("base64"))).toBe(true)
    expect(startsWithHead(head, head.toString("base64"))).toBe(true)
    expect(startsWithHead(head, bytesOf(HEAD_BYTES, 1).toString("base64"))).toBe(false)
  })

  it("compares a file shorter than the head as a whole", () => {
    expect(startsWithHead(bytesOf(5), bytesOf(5).toString("base64"))).toBe(true)
    expect(startsWithHead(bytesOf(5), bytesOf(6).toString("base64"))).toBe(false)
  })
})
