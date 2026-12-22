import type { Attachment } from "@shared/domain.ts"
import { beforeEach, expect, it, vi } from "vitest"
import { documentStorage } from "@/lib/storage"
import { type DraftImage, useDrafts } from "./drafts"

vi.mock("@/lib/storage", () => {
  const items = new Map<string, string>()
  return {
    documentStorage: {
      getItem: (name: string) => items.get(name) ?? null,
      setItem: (name: string, value: string) => void items.set(name, value),
      removeItem: (name: string) => void items.delete(name),
    },
  }
})

const image = (id: string): DraftImage => ({
  attachment: {
    id,
    name: `${id}.png`,
    path: `/staged/${id}.png`,
    mime: "image/png",
    kind: "image",
    bytes: 1,
  } as Attachment,
  preview: `file:///${id}.png`,
})

beforeEach(() => useDrafts.setState({ byThreadId: {}, images: {}, workspaces: {}, sending: {} }))

it("takes the text and images together and leaves the composer empty", () => {
  useDrafts.getState().setText("t1", "describe this")
  useDrafts.getState().addImages("t1", [image("a")])

  expect(useDrafts.getState().take("t1")).toEqual({ text: "describe this", images: [image("a")] })
  expect(useDrafts.getState().byThreadId.t1).toBeUndefined()
  expect(useDrafts.getState().images.t1).toBeUndefined()
})

it("puts a failed draft's images back ahead of the ones attached since", () => {
  useDrafts.getState().addImages("t1", [image("a")])
  const sent = useDrafts.getState().take("t1")
  useDrafts.getState().addImages("t1", [image("b")])

  useDrafts.getState().restore("t1", sent)

  expect(useDrafts.getState().images.t1).toEqual([image("a"), image("b")])
})

const saved = () => JSON.parse(documentStorage.getItem("hinacode.drafts") as string).state
const pending = () => new Promise(() => {})

it("keeps a sending prompt in the saved draft ahead of the text typed since", () => {
  useDrafts.getState().setText("t1", "first prompt")
  useDrafts.getState().take("t1")
  void useDrafts.getState().trackSending("t1", { text: "first prompt", prompt: "first prompt" }, pending)
  useDrafts.getState().setText("t1", "typed since")

  expect(saved().byThreadId).toEqual({ t1: "first prompt\ntyped since" })
})

it("does not save image names for a sending prompt without text", () => {
  useDrafts.getState().addImages("t1", [image("a")])
  useDrafts.getState().take("t1")
  void useDrafts.getState().trackSending("t1", { text: "a.png", prompt: "" }, pending)

  expect(saved().byThreadId).toEqual({})
})

it("removes one image by its attachment id", () => {
  useDrafts.getState().addImages("t1", [image("a"), image("b")])

  useDrafts.getState().removeImage("t1", "a")

  expect(useDrafts.getState().images.t1).toEqual([image("b")])
})
