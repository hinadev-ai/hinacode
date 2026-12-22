import { beforeEach, expect, it, vi } from "vitest"
import type { RememberedAnswers } from "./connection"

const writes: [file: string, title: unknown][] = []
const docFiles = new Map<string, string>()
const docWrites: [file: string, value: string][] = []

vi.mock("expo-file-system", () => ({
  Paths: { cache: "cache", document: "document" },
  File: class {
    constructor(
      readonly directory: string,
      readonly name: string,
    ) {}
    get exists() {
      return this.directory === "document" && docFiles.has(this.name)
    }
    textSync() {
      return docFiles.get(this.name) ?? ""
    }
    write(content: string) {
      writes.push([this.name, JSON.parse(content)["threads.list"].result[0]])
    }
    writeSync(content: string) {
      docFiles.set(this.name, content)
      docWrites.push([this.name, content])
    }
    delete() {
      docFiles.delete(this.name)
    }
  },
}))
vi.mock("expo-secure-store", () => ({}))

const { documentStorage, flushDocumentStorage, saveAnswers } = await import("./storage")

const listing = (title: string): RememberedAnswers => ({ "threads.list": { payload: "null", result: [title] } })

beforeEach(() => {
  writes.length = 0
  docFiles.clear()
  docWrites.length = 0
})

it("writes only the newest answers when saves queue up", async () => {
  const first = saveAnswers("a", listing("first"))
  const second = saveAnswers("a", listing("second"))
  const third = saveAnswers("a", listing("third"))
  await Promise.all([first, second, third])
  expect(writes).toEqual([["answers-a.json", "third"]])
})

it("writes each server's own newest answers when their saves interleave", async () => {
  await Promise.all([
    saveAnswers("a", listing("a-first")),
    saveAnswers("b", listing("b-first")),
    saveAnswers("a", listing("a-newest")),
    saveAnswers("b", listing("b-newest")),
  ])
  expect(writes).toHaveLength(2)
  expect(Object.fromEntries(writes)).toEqual({ "answers-a.json": "a-newest", "answers-b.json": "b-newest" })
})

it("coalesces rapid documentStorage writes, serves reads from memory, and flushes on demand", () => {
  vi.useFakeTimers()
  try {
    documentStorage.setItem("drafts", "a")
    documentStorage.setItem("drafts", "ab")
    documentStorage.setItem("drafts", "abc")

    expect(documentStorage.getItem("drafts")).toBe("abc")
    expect(docWrites).toEqual([])

    vi.advanceTimersByTime(400)
    expect(docWrites).toEqual([["drafts.json", "abc"]])

    documentStorage.setItem("drafts", "abcd")
    flushDocumentStorage()
    expect(docWrites).toEqual([
      ["drafts.json", "abc"],
      ["drafts.json", "abcd"],
    ])

    documentStorage.setItem("drafts", "cancelled")
    documentStorage.removeItem("drafts")
    vi.advanceTimersByTime(500)
    expect(documentStorage.getItem("drafts")).toBeNull()
    expect(docFiles.has("drafts.json")).toBe(false)
    expect(docWrites).toHaveLength(2)
  } finally {
    vi.useRealTimers()
  }
})
