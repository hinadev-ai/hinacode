import type { Attachment } from "@shared/domain.ts"
import { beforeEach, expect, it, vi } from "vitest"
import { type DraftFile, useDrafts } from "./drafts"

const saved = vi.hoisted(() => new Map<string, string>())
const deleted = vi.hoisted(() => [] as string[])

vi.mock("@/lib/storage", () => ({
  documentStorage: {
    getItem: (name: string) => saved.get(name) ?? null,
    setItem: (name: string, value: string) => void saved.set(name, value),
    removeItem: (name: string) => void saved.delete(name),
  },
}))
vi.mock("@/lib/draft-file-store", () => ({
  keepsDraftFiles: true,
  deleteDraftFiles: (files: readonly { id: string }[]) => void deleted.push(...files.map(({ id }) => id)),
}))

const file = (id: string, change: Partial<DraftFile> = {}): DraftFile => ({
  id,
  name: `${id}.pdf`,
  mime: "application/pdf",
  bytes: 1,
  saved: true,
  attachment: { id: `staged-${id}` } as Attachment,
  upload: null,
  ...change,
})

const restart = async () => {
  const stored = saved.get("hinacode.drafts")!
  useDrafts.setState({ byThreadId: {}, files: {}, workspaces: {} })
  saved.set("hinacode.drafts", stored)
  await useDrafts.persist.rehydrate()
}

beforeEach(() => {
  deleted.length = 0
  useDrafts.setState({ byThreadId: {}, files: {}, workspaces: {} })
})

it("clears only what was sent and keeps what was added since", () => {
  const { setText, addFiles, clearSent } = useDrafts.getState()
  setText("t1", "describe this")
  addFiles("t1", [file("a")])
  const sent = { text: "describe this", files: useDrafts.getState().files.t1! }
  setText("t1", "describe this and that")
  addFiles("t1", [file("b")])

  clearSent("t1", sent)

  expect(useDrafts.getState().byThreadId.t1).toBe("and that")
  expect(useDrafts.getState().files.t1).toEqual([file("b")])
  expect(deleted).toEqual(["a"])
})

it("puts a restored message's files ahead of the ones attached since", () => {
  useDrafts.getState().addFiles("t1", [file("b")])

  useDrafts.getState().restore("t1", { text: "", files: [file("a")] })

  expect(useDrafts.getState().files.t1).toEqual([file("a"), file("b")])
})

it("removes one file and its copy", () => {
  useDrafts.getState().addFiles("t1", [file("a"), file("b")])

  useDrafts.getState().removeFile("t1", "a")

  expect(useDrafts.getState().files.t1).toEqual([file("b")])
  expect(deleted).toEqual(["a"])
})

it("loads a draft saved before files were kept", async () => {
  saved.set("hinacode.drafts", JSON.stringify({ state: { byThreadId: { t1: "old draft" } }, version: 0 }))

  await useDrafts.persist.rehydrate()

  expect(useDrafts.getState().byThreadId.t1).toBe("old draft")
  expect(useDrafts.getState().files).toEqual({})
})

it("keeps files over a restart, and holds one whose upload was cut off", async () => {
  useDrafts.getState().addFiles("t1", [
    file("done"),
    file("cut", { attachment: null, upload: "uploading" }),
    file("refused", { attachment: null, upload: "failed" }),
  ])

  await restart()

  expect(useDrafts.getState().files.t1).toEqual([
    file("done"),
    file("cut", { attachment: null, upload: null }),
    file("refused", { attachment: null, upload: "failed" }),
  ])
})
