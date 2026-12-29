import type { Attachment } from "@shared/domain.ts"
import { beforeEach, expect, it, vi } from "vitest"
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

beforeEach(() => useDrafts.setState({ byThreadId: {}, images: {}, workspaces: {} }))

it("clears only what was sent and keeps what was typed since", () => {
  useDrafts.getState().setText("t1", "describe this")
  useDrafts.getState().addImages("t1", [image("a")])
  const sent = { text: "describe this", images: useDrafts.getState().images.t1! }
  useDrafts.getState().setText("t1", "describe this and that")
  useDrafts.getState().addImages("t1", [image("b")])

  useDrafts.getState().clearSent("t1", sent)

  expect(useDrafts.getState().byThreadId.t1).toBe("and that")
  expect(useDrafts.getState().images.t1).toEqual([image("b")])
})

it("puts a failed draft's images back ahead of the ones attached since", () => {
  useDrafts.getState().addImages("t1", [image("a")])
  const sent = { text: "", images: useDrafts.getState().images.t1! }
  useDrafts.getState().clearSent("t1", sent)
  useDrafts.getState().addImages("t1", [image("b")])

  useDrafts.getState().restore("t1", sent)

  expect(useDrafts.getState().images.t1).toEqual([image("a"), image("b")])
})

it("removes one image by its attachment id", () => {
  useDrafts.getState().addImages("t1", [image("a"), image("b")])

  useDrafts.getState().removeImage("t1", "a")

  expect(useDrafts.getState().images.t1).toEqual([image("b")])
})
