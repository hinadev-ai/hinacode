import { expect, it } from "vitest"
import { type NoteCalls, saveNote } from "./project-notes"

const machine = (files: Record<string, string>) => {
  const calls: NoteCalls = {
    create: async ({ path }) => {
      if (path in files) throw new Error("exists")
      files[path] = ""
    },
    write: async ({ path, content, expected }) => {
      if (files[path] !== expected) throw new Error("conflict")
      files[path] = content
    },
  }
  return { files, calls }
}

const note = { root: "/project", path: "MEMORY.md" }

it("replaces the text it was opened with", async () => {
  const { files, calls } = machine({ "MEMORY.md": "old" })
  await saveNote(calls, note, { base: "old", text: "new" })
  expect(files["MEMORY.md"]).toBe("new")
})

it("creates a missing note", async () => {
  const { files, calls } = machine({})
  await saveNote(calls, note, { base: null, text: "first" })
  expect(files["MEMORY.md"]).toBe("first")
})

it("keeps what the project wrote in the meantime", async () => {
  const { files, calls } = machine({ "MEMORY.md": "from the project" })
  await expect(saveNote(calls, note, { base: "old", text: "mine" })).rejects.toThrow("conflict")
  await expect(saveNote(calls, note, { base: null, text: "mine" })).rejects.toThrow("conflict")
  expect(files["MEMORY.md"]).toBe("from the project")
})

it("finishes a save that stopped after creating the note", async () => {
  const { files, calls } = machine({ "MEMORY.md": "" })
  await saveNote(calls, note, { base: null, text: "first" })
  expect(files["MEMORY.md"]).toBe("first")
})
