import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, onTestFinished, test } from "vitest"
import { MAX_ARTIFACT_BYTES, openArtifactStore } from "./store.ts"
import { artifactTools } from "./tools.ts"
import { describeScene } from "./whiteboard.ts"

const openTemporaryStore = () => {
  const root = mkdtempSync(join(tmpdir(), "hinacode-artifacts-"))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  return openArtifactStore(root)
}

test("publishes, lists and reads back an artifact through the tool handlers", async () => {
  const store = openTemporaryStore()
  const { publish_artifact, list_artifacts, read_artifact } = artifactTools

  const published = await publish_artifact.handle(
    store,
    publish_artifact.input.parse({
      title: "Notes",
      files: [
        { path: "index.html", content: "<p>notes</p>" },
        { path: "dot.png", content: "iVBORw==", encoding: "base64" },
      ],
    }),
    {},
  )
  const id = published.match(/^Published artifact ([a-z0-9]+) version 1:/)?.[1] ?? ""

  expect(JSON.parse(await list_artifacts.handle(store, {}, {}))).toEqual([
    { id, title: "Notes", version: 1, updatedAt: expect.any(String) },
  ])
  expect(JSON.parse(await read_artifact.handle(store, { id }, {}))).toMatchObject({ id, entry: "index.html" })
  expect(await read_artifact.handle(store, { id, path: "index.html" }, {})).toBe("<p>notes</p>")
  await expect(read_artifact.handle(store, { id, path: "dot.png" }, {})).rejects.toThrow(/binary \(image\/png\)/)
  await expect(read_artifact.handle(store, { id: "gone" }, {})).rejects.toThrow(/No artifact has the id "gone"/)
})

test("reads common text formats back as text", async () => {
  const store = openTemporaryStore()
  const files = {
    "data.csv": "a,b\n1,2\n",
    "data.tsv": "a\tb\n",
    "feed.xml": "<feed/>",
    "config.yaml": "a: 1\n",
    "config.yml": "b: 2\n",
    "app.ts": "export const a: number = 1\n",
    "app.js.map": '{"version":3}',
    "Cargo.toml": "[package]\n",
  }
  const { id } = await store.publish({
    title: "Data",
    entry: "data.csv",
    files: Object.entries(files).map(([path, content]) => ({ path, content })),
  })

  for (const [path, content] of Object.entries(files))
    expect(await artifactTools.read_artifact.handle(store, { id, path }, {})).toBe(content)
})

test("reads a CSV published while its manifest recorded it as binary", async () => {
  const root = mkdtempSync(join(tmpdir(), "hinacode-artifacts-"))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const { id } = await openArtifactStore(root).publish({
    title: "Data",
    entry: "data.csv",
    files: [{ path: "data.csv", content: "a,b\n" }],
  })
  const manifestPath = join(root, id, "artifact.json")
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"))
  manifest.files[0].type = "application/octet-stream"
  writeFileSync(manifestPath, JSON.stringify(manifest))

  expect(await artifactTools.read_artifact.handle(openArtifactStore(root), { id, path: "data.csv" }, {})).toBe("a,b\n")
})

test("lists nothing in an empty store", async () => {
  expect(await artifactTools.list_artifacts.handle(openTemporaryStore(), {}, {})).toBe("No artifacts yet.")
})

test("publishes a document and refuses an update that would drop the developer's edits", async () => {
  const store = openTemporaryStore()
  const { publish_document, list_artifacts, read_artifact } = artifactTools

  const published = await publish_document.handle(
    store,
    publish_document.input.parse({ title: "Release plan", markdown: "# Release plan\n" }),
    { threadId: "thread-1" },
  )
  const id = published.match(/^Published document ([a-z0-9]+) version 1:/)?.[1] ?? ""
  expect(published).toContain(`id "${id}" and revision 1`)
  expect(JSON.parse(await list_artifacts.handle(store, {}, { threadId: "thread-1" }))).toEqual([
    { id, kind: "document", title: "Release plan", version: 1, updatedAt: expect.any(String) },
  ])

  const developer = { kind: "document" as const, id, title: "Release plan", author: "developer" as const }
  await store.publish({ ...developer, markdown: "# Release plan\n\nDraft.\n", baseRevision: 1 })
  await store.publish({ ...developer, markdown: "# Release plan\n\nEdited.\n", baseRevision: 2 })
  await expect(
    publish_document.handle(
      store,
      publish_document.input.parse({ id, revision: 1, title: "Release plan", markdown: "# Release plan\n\nMine.\n" }),
      { threadId: "thread-1" },
    ),
  ).rejects.toThrow(/edited document \w+ after your revision 1\. It is now at revision 3[\s\S]*Edited\./)
  expect(await read_artifact.handle(store, { id, path: "document.md" }, {})).toBe("# Release plan\n\nEdited.\n")
  expect(publish_document.input.safeParse({ id, title: "Release plan", markdown: "" }).success).toBe(false)
})

test("keeps a document's name, which the developer may have changed, when the agent updates without a title", async () => {
  const store = openTemporaryStore()
  const { publish_document } = artifactTools
  const published = await store.publish({ kind: "document", title: "Notes", markdown: "one" })
  await store.rename(published.id, "Launch notes")

  const reply = await publish_document.handle(
    store,
    publish_document.input.parse({ id: published.id, revision: 1, markdown: "two" }),
    {},
  )

  expect(reply).toContain('"Launch notes"')
  expect(publish_document.input.safeParse({ markdown: "new" }).success).toBe(false)
})

const temporaryFile = (name: string, content: string | Uint8Array) => {
  const directory = mkdtempSync(join(tmpdir(), "hinacode-artifact-source-"))
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, name)
  writeFileSync(path, content)
  return path
}

const lineWrappedBase64 = (size: number) =>
  Buffer.alloc(size)
    .toString("base64")
    .replace(/(.{76})/g, "$1\n")

test("publishes a page's text and binary files from paths on disk", async () => {
  const store = openTemporaryStore()
  const { publish_artifact } = artifactTools
  const pixel = new Uint8Array([0x89, 0x50, 0x00, 0xff])

  const published = await publish_artifact.handle(
    store,
    publish_artifact.input.parse({
      title: "Report",
      files: [
        { path: "index.html", sourcePath: temporaryFile("report.html", "<h1>日本語</h1>") },
        { path: "dot.png", sourcePath: temporaryFile("dot.png", pixel) },
        { path: "inline.txt", content: "inline" },
      ],
    }),
    {},
  )
  const id = published.match(/^Published artifact ([a-z0-9]+) version 1:/)?.[1] ?? ""

  const read = async (path: string) => (await store.file(id, path))?.bytes ?? new Uint8Array()
  expect(new TextDecoder().decode(await read("index.html"))).toBe("<h1>日本語</h1>")
  expect(new Uint8Array(await read("dot.png"))).toEqual(pixel)
  expect(new TextDecoder().decode(await read("inline.txt"))).toBe("inline")
})

test("publishes a document from a path on disk and still refuses a stale revision", async () => {
  const store = openTemporaryStore()
  const { publish_document, read_artifact } = artifactTools
  const sourcePath = temporaryFile("plan.md", "# Plan\n")

  const published = await publish_document.handle(
    store,
    publish_document.input.parse({ title: "Plan", sourcePath }),
    {},
  )
  const id = published.match(/^Published document ([a-z0-9]+) version 1:/)?.[1] ?? ""
  expect(await read_artifact.handle(store, { id, path: "document.md" }, {})).toBe("# Plan\n")

  await store.publish({ kind: "document", id, author: "developer", markdown: "# Edited\n", baseRevision: 1 })
  await expect(
    publish_document.handle(store, publish_document.input.parse({ id, revision: 1, sourcePath }), {}),
  ).rejects.toThrow(/after your revision 1[\s\S]*# Edited/)
})

test("takes exactly one of the inline content and its sourcePath", () => {
  const { publish_artifact, publish_document } = artifactTools
  const page = (file: object) =>
    publish_artifact.input.safeParse({ title: "Page", files: [{ path: "a.html", ...file }] })
  const document = (input: object) => publish_document.input.safeParse({ title: "Doc", ...input })

  expect(page({}).error?.issues[0]?.message).toBe("Pass either content or sourcePath.")
  expect(page({ content: "", sourcePath: "/a" }).success).toBe(false)
  expect(document({}).error?.issues[0]?.message).toBe("Pass either markdown or sourcePath.")
  expect(document({ markdown: "", sourcePath: "/a" }).success).toBe(false)
})

test("explains a sourcePath it cannot read and writes nothing", async () => {
  const store = openTemporaryStore()
  const { publish_document } = artifactTools
  const publish = (sourcePath: string) =>
    publish_document.handle(store, publish_document.input.parse({ title: "Doc", sourcePath }), {})
  const oversized = temporaryFile("big.md", new Uint8Array(MAX_ARTIFACT_BYTES + 1))

  await expect(publish("plan.md")).rejects.toThrow('sourcePath must be absolute, but got "plan.md".')
  await expect(publish("/no/such/file.md")).rejects.toThrow(/Cannot read sourcePath "\/no\/such\/file\.md": .*ENOENT/)
  await expect(publish(tmpdir())).rejects.toThrow(/is not a file/)
  await expect(publish(oversized)).rejects.toThrow(/A version holds at most/)
  expect(await store.list()).toEqual([])
})

test("refuses sourcePaths that together pass the size cap before reading any of them", async () => {
  const store = openTemporaryStore()
  const { publish_artifact } = artifactTools
  const half = new Uint8Array(MAX_ARTIFACT_BYTES / 2 + 1)
  const unreadable = temporaryFile("locked.html", "<p>")
  chmodSync(unreadable, 0o000)

  await expect(
    publish_artifact.handle(
      store,
      publish_artifact.input.parse({
        title: "Bundle",
        files: [
          { path: "index.html", sourcePath: unreadable },
          { path: "a.bin", sourcePath: temporaryFile("a.bin", half) },
          { path: "b.bin", sourcePath: temporaryFile("b.bin", half) },
        ],
      }),
      {},
    ),
  ).rejects.toThrow(/A version holds at most/)
  expect(await store.list()).toEqual([])
})

test("publishes a line-wrapped base64 file whose decoded bytes fit under the cap", async () => {
  const store = openTemporaryStore()
  const { publish_artifact } = artifactTools
  const size = MAX_ARTIFACT_BYTES - 1024

  const published = await publish_artifact.handle(
    store,
    publish_artifact.input.parse({
      title: "Wrapped",
      files: [{ path: "index.html", content: lineWrappedBase64(size), encoding: "base64" }],
    }),
    {},
  )
  const id = /^Published artifact ([a-z0-9]+) version 1:/.exec(published)?.[1] ?? ""

  expect((await store.file(id, "index.html"))?.bytes.byteLength).toBe(size)
})

test("refuses a line-wrapped base64 file whose decoded bytes pass the cap before reading source files", async () => {
  const store = openTemporaryStore()
  const { publish_artifact } = artifactTools
  const unreadable = temporaryFile("locked.html", "<p>")
  chmodSync(unreadable, 0o000)

  await expect(
    publish_artifact.handle(
      store,
      publish_artifact.input.parse({
        title: "Bundle",
        files: [
          { path: "index.html", content: lineWrappedBase64(MAX_ARTIFACT_BYTES + 1024), encoding: "base64" },
          { path: "extra.html", sourcePath: unreadable },
        ],
      }),
      {},
    ),
  ).rejects.toThrow(/A version holds at most/)
  expect(await store.list()).toEqual([])
})

test("refuses a binary sourcePath for a document and writes nothing", async () => {
  const store = openTemporaryStore()
  const { publish_document } = artifactTools
  const publish = (sourcePath: string) =>
    publish_document.handle(store, publish_document.input.parse({ title: "Doc", sourcePath }), {})
  const png = temporaryFile("shot.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0x00]))
  const nulls = temporaryFile("blank.md", new Uint8Array(16))

  await expect(publish(png)).rejects.toThrow(`"${png}" is not UTF-8 text. A document's sourcePath must be Markdown.`)
  await expect(publish(nulls)).rejects.toThrow(`"${nulls}" is not UTF-8 text.`)
  expect(await store.list()).toEqual([])
})

const idIn = (result: string) => /^Published \w+ ([a-z0-9]+) version \d+:/.exec(result)?.[1] ?? ""

test("comments on a document's quote as the calling thread, replies and resolves", async () => {
  const store = openTemporaryStore()
  const { comment_on_artifact, read_artifact } = artifactTools
  const document = await store.publish({ kind: "document", title: "Plan", markdown: "The migration runs first." })
  const comment = (input: object) =>
    comment_on_artifact.handle(store, comment_on_artifact.input.parse({ id: document.id, ...input }), {
      threadId: "thread-1",
    })

  const started = await comment({ quote: "migration runs", body: "Before or after the deploy?" })
  const commentId = /^Started comment (c_[a-z0-9]+) on artifact /.exec(started)?.[1] ?? ""
  expect(started).toBe(
    `Started comment ${commentId} on artifact ${document.id}. The developer's answer arrives as a message.`,
  )
  expect((await store.feedback(document.id))?.comments[0]).toMatchObject({
    anchor: { kind: "text", quote: "migration runs", prefix: "", suffix: "" },
    messages: [{ author: { kind: "agent", threadId: "thread-1" }, body: "Before or after the deploy?" }],
  })
  await store.comment(document.id, {
    comment: commentId,
    author: { kind: "developer" },
    body: "After.\nIt needs the table.",
  })

  expect(await read_artifact.handle(store, { id: document.id }, {})).toContain(
    [
      "Open comments:",
      `- ${commentId} on the quote "migration runs", waiting on you`,
      "  agent (thread thread-1): Before or after the deploy?",
      "  developer: After.",
      "    It needs the table.",
    ].join("\n"),
  )
  expect(await comment({ comment: commentId, body: "Moved it.", resolve: true })).toBe(
    `Replied on comment ${commentId} of artifact ${document.id}. It is resolved.`,
  )
  expect(await read_artifact.handle(store, { id: document.id }, {})).not.toContain("Open comments")
  await expect(comment({ comment: "c_gone", body: "Hi" })).rejects.toThrow(/has no comment "c_gone"/)
})

test("takes one anchor for a new comment and none for a reply", () => {
  const { comment_on_artifact } = artifactTools
  const issue = (input: object) => comment_on_artifact.input.safeParse({ id: "a", ...input }).error?.issues[0]?.message

  expect(issue({ body: "Hi" })).toBeUndefined()
  expect(issue({ comment: "c_1", resolve: true })).toBeUndefined()
  expect(issue({ quote: "x", elements: ["a"], body: "Hi" })).toBe("Pass at most one of quote, elements, or cells.")
  expect(issue({ comment: "c_1", quote: "x", body: "Hi" })).toMatch(/keeps its comment's anchor/)
  expect(issue({ body: " " })).toBe("Pass a body, or comment and resolve to only resolve it.")
  expect(issue({ resolve: true })).toBe("Pass a body, or comment and resolve to only resolve it.")
})

test("publishes a whiteboard, merges what the agent sends and summarizes the scene", async () => {
  const store = openTemporaryStore()
  const { publish_whiteboard, read_artifact, list_artifacts } = artifactTools
  const publish = (input: object) =>
    publish_whiteboard.handle(store, publish_whiteboard.input.parse(input), { threadId: "thread-1" })

  const first = await publish({
    title: "Checkout",
    elements: [
      { id: "api", type: "rectangle", x: 0, y: 0, width: 180.4, height: 80, label: { text: "API" } },
      { id: "db", type: "ellipse", x: 300, y: 0, width: 120, height: 80, label: { text: "Postgres" } },
    ],
  })
  const id = idIn(first)
  expect(first).toBe(
    `Published whiteboard ${id} version 1: "Checkout". Pass id "${id}" to publish_whiteboard to add, change or remove elements.`,
  )
  await publish({
    id,
    elements: [
      { id: "api-db", type: "arrow", x: 180, y: 40, start: { id: "api" }, end: { id: "db" }, label: { text: "reads" } },
    ],
  })
  await publish({ id, elements: [], remove: ["db"] })

  expect(await read_artifact.handle(store, { id }, {})).toMatch(
    /"kind": "whiteboard"[\s\S]*\n\nElements:\napi rectangle "API" at 0,0 180x80\napi-db arrow: api -> db "reads"$/,
  )
  expect(JSON.parse(await list_artifacts.handle(store, {}, { threadId: "thread-1" }))).toEqual([
    { id, kind: "whiteboard", title: "Checkout", version: 3, updatedAt: expect.any(String) },
  ])
  expect(publish_whiteboard.input.safeParse({ title: "Board", elements: [{ type: "text" }] }).success).toBe(false)
  expect(publish_whiteboard.input.safeParse({ elements: [] }).success).toBe(false)
})

test("summarizes a scene the developer saved with bound text and arrow bindings", () => {
  expect(
    describeScene([
      { id: "box", type: "rectangle", x: 10.6, y: 20, width: 100, height: 50 },
      { id: "box-text", type: "text", text: "Queue", containerId: "box" },
      { id: "gone", type: "rectangle", isDeleted: true },
      { id: "line", type: "arrow", x: 0, y: 0, startBinding: { elementId: "box" }, endBinding: null },
      { id: "free", type: "freedraw" },
    ]),
  ).toBe(['box rectangle "Queue" at 11,20 100x50', "line arrow: box -> ?", "free freedraw"].join("\n"))
  expect(describeScene([])).toBe("The whiteboard is empty.")
})

test("writes records and reads them back through the data tools", async () => {
  const store = openTemporaryStore()
  const { id } = await store.publish({ title: "Poll", files: [{ path: "index.html", content: "<p>poll</p>" }] })
  const { read_artifact_data, write_artifact_data } = artifactTools
  const write = (input: unknown) => write_artifact_data.handle(store, write_artifact_data.input.parse(input), {})
  const read = (input: unknown) => read_artifact_data.handle(store, read_artifact_data.input.parse(input), {})

  expect(await read({ id })).toBe("[]")
  expect(await write({ id, collection: "votes", key: "developer", value: { choice: "b" } })).toMatch(
    /votes\/developer.*version 1/,
  )
  await write({ id, collection: "status", key: "decision", value: { text: "Open" } })

  expect(JSON.parse(await read({ id, collection: "votes" }))).toEqual([
    { collection: "votes", key: "developer", version: 1, value: { choice: "b" }, updatedAt: expect.any(String) },
  ])
  expect(JSON.parse(await read({ id }))).toHaveLength(2)
  expect(await write({ id, collection: "votes", key: "developer", remove: true })).toMatch(/votes\/developer/)
  expect(JSON.parse(await read({ id }))).toMatchObject([{ collection: "status", key: "decision" }])
})

test("asks for exactly one of value and remove", () => {
  const { write_artifact_data } = artifactTools
  const base = { id: "aaaaaaaaaaaa", collection: "votes", key: "developer" }

  expect(write_artifact_data.input.safeParse(base).success).toBe(false)
  expect(write_artifact_data.input.safeParse({ ...base, value: { a: 1 }, remove: true }).success).toBe(false)
  expect(write_artifact_data.input.safeParse({ ...base, value: { a: 1 } }).success).toBe(true)
  expect(write_artifact_data.input.safeParse({ ...base, remove: true }).success).toBe(true)
})

test("explains a data conflict with the current record and version", async () => {
  const store = openTemporaryStore()
  const { id } = await store.publish({ title: "Poll", files: [{ path: "index.html", content: "<p>poll</p>" }] })
  await store.writeData(id, { collection: "tally", key: "b", value: { count: 4 } })
  await store.writeData(id, { collection: "tally", key: "b", value: { count: 5 } })
  const { write_artifact_data } = artifactTools

  await expect(
    write_artifact_data.handle(
      store,
      write_artifact_data.input.parse({ id, collection: "tally", key: "b", value: { count: 5 }, ifVersion: 1 }),
      {},
    ),
  ).rejects.toThrow(/tally\/b is at version 2[\s\S]*write again with ifVersion 2[\s\S]*"count": 5/)
  await expect(
    write_artifact_data.handle(
      store,
      write_artifact_data.input.parse({ id, collection: "tally", key: "c", value: { count: 1 }, ifVersion: 3 }),
      {},
    ),
  ).rejects.toThrow(/tally\/c does not exist[\s\S]*ifVersion 0/)
})
