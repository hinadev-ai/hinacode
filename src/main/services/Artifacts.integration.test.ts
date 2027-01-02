import { EventEmitter } from "node:events"
import { mkdtempSync, type FSWatcher, type watch } from "node:fs"
import { writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { openArtifactStore } from "@hinacode/artifacts"
import { Effect, Layer, Queue } from "effect"
import type { PushEvent } from "../../shared/contract.ts"
import { Artifacts, layer } from "./Artifacts.ts"
import { Events } from "./Events.ts"

const withArtifacts = <A, E>(root: string, use: (pushes: Queue.Queue<PushEvent>) => Effect.Effect<A, E, Artifacts>) =>
  Effect.gen(function* () {
    const pushes = yield* Queue.unbounded<PushEvent>()
    const events = Layer.succeed(Events, { publish: (event) => Queue.offer(pushes, event).pipe(Effect.asVoid) })
    return yield* use(pushes).pipe(Effect.provide(layer(root).pipe(Layer.provide(events))))
  })

const page = (title: string, html: string) => ({ title, files: [{ path: "index.html", content: html }] })

describe("Artifacts", () => {
  it.live("pushes artifact.updated when anyone writes a manifest, once per version", () =>
    Effect.gen(function* () {
      const root = mkdtempSync(join(tmpdir(), "kk-artifacts-"))
      const elsewhere = openArtifactStore(root)
      const existing = yield* Effect.promise(() => elsewhere.publish(page("Before", "<p>old</p>")))

      const updates = yield* withArtifacts(root, (pushes) =>
        Effect.gen(function* () {
          const first = yield* Effect.promise(() => elsewhere.publish(page("Report", "<p>1</p>")))
          const pushed = [yield* Queue.take(pushes)]
          yield* Effect.promise(() => elsewhere.publish({ ...page("Report", "<p>2</p>"), id: first.id }))
          pushed.push(yield* Queue.take(pushes))
          yield* Effect.sleep("200 millis")
          return [...pushed, ...(yield* Queue.clear(pushes))]
        }),
      )

      expect(
        updates.map((event) => event.type === "artifact.updated" && [event.artifact.title, event.artifact.version]),
      ).toEqual([
        ["Report", 1],
        ["Report", 2],
      ])
      expect(updates.some((event) => event.type === "artifact.updated" && event.artifact.id === existing.id)).toBe(
        false,
      )
    }),
  )

  it.live("pushes artifact.feedback when anyone writes an artifact's feedback", () =>
    Effect.gen(function* () {
      const root = mkdtempSync(join(tmpdir(), "kk-artifacts-"))
      const elsewhere = openArtifactStore(root)
      const document = yield* Effect.promise(() => elsewhere.publish({ kind: "document", title: "Plan", markdown: "" }))

      const pushed = yield* withArtifacts(root, (pushes) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => elsewhere.comment(document.id, { author: { kind: "agent" }, body: "Ready?" }))
          const first = yield* Queue.take(pushes)
          yield* Effect.sleep("200 millis")
          return [first, ...(yield* Queue.clear(pushes))]
        }),
      )

      expect(pushed).toEqual([{ type: "artifact.feedback", id: document.id }])
    }),
  )

  it.live("saves artifact data, pushes artifact.data and answers a stale write with the current record", () =>
    Effect.gen(function* () {
      const root = mkdtempSync(join(tmpdir(), "kk-artifacts-"))
      const { id } = yield* Effect.promise(() => openArtifactStore(root).publish(page("Poll", "<p>poll</p>")))

      const [written, pushed, stale, read, removed, missing, invalid] = yield* withArtifacts(root, (pushes) =>
        Artifacts.use((artifacts) =>
          Effect.gen(function* () {
            return [
              yield* artifacts.writeData({ id, collection: "votes", key: "developer", value: { choice: "b" } }),
              yield* Queue.take(pushes),
              yield* artifacts.writeData({
                id,
                collection: "votes",
                key: "developer",
                value: { choice: "c" },
                ifVersion: 0,
              }),
              yield* artifacts.readData({ id, collection: "votes" }),
              yield* artifacts.writeData({ id, collection: "votes", key: "developer", remove: true }),
              yield* Effect.flip(artifacts.readData({ id: "gone" })),
              yield* Effect.flip(artifacts.writeData({ id, collection: "", key: "a", value: {} })),
            ] as const
          }),
        ),
      )

      const record = {
        collection: "votes",
        key: "developer",
        version: 1,
        value: { choice: "b" },
        updatedAt: expect.any(String),
      }
      expect(written).toEqual({ type: "written", record })
      expect(pushed).toEqual({ type: "artifact.data", id })
      expect(stale).toEqual({ type: "conflict", current: record })
      expect(read).toEqual([record])
      expect(removed).toEqual({ type: "removed" })
      expect(missing._tag).toBe("NotFoundError")
      expect(invalid).toMatchObject({
        _tag: "ArtifactDataError",
        message: expect.stringMatching(/1 to 128 characters/),
      })
    }),
  )

  it.live("saves the developer's whiteboard and answers a stale save with the current scene", () =>
    Effect.gen(function* () {
      const root = mkdtempSync(join(tmpdir(), "kk-artifacts-"))
      const board = yield* Effect.promise(() =>
        openArtifactStore(root).publish({
          kind: "whiteboard",
          title: "Board",
          patch: { upsert: [{ id: "api", type: "rectangle" }] },
        }),
      )
      const [read, saved, stale, missing] = yield* withArtifacts(root, () =>
        Artifacts.use((artifacts) =>
          Effect.gen(function* () {
            const current = yield* artifacts.readWhiteboard(board.id)
            const scene = { elements: [...current.scene.elements, { id: "db", type: "ellipse" }] }
            return [
              current,
              yield* artifacts.saveWhiteboard({ id: board.id, baseRevision: current.revision, scene }),
              yield* artifacts.saveWhiteboard({
                id: board.id,
                baseRevision: current.revision,
                scene: { elements: [] },
              }),
              yield* Effect.flip(artifacts.readWhiteboard("gone")),
            ] as const
          }),
        ),
      )

      expect(read).toEqual({
        version: 1,
        revision: 1,
        scene: { elements: [{ id: "api", type: "rectangle" }], files: {} },
      })
      expect(saved).toEqual({ type: "saved", version: 2, revision: 2 })
      expect(stale).toEqual({
        type: "conflict",
        version: 2,
        revision: 2,
        scene: {
          elements: [
            { id: "api", type: "rectangle" },
            { id: "db", type: "ellipse" },
          ],
          files: {},
        },
      })
      expect(missing._tag).toBe("NotFoundError")
    }),
  )

  it.live("previews the entry for an empty path and fails for an unknown file", () =>
    Effect.gen(function* () {
      const root = mkdtempSync(join(tmpdir(), "kk-artifacts-"))
      const { id } = yield* Effect.promise(() => openArtifactStore(root).publish(page("Hello", "<h1>hi</h1>")))
      const [entry, missing] = yield* withArtifacts(root, () =>
        Artifacts.use((artifacts) =>
          Effect.all([artifacts.preview(id, ""), Effect.flip(artifacts.preview(id, "gone.html"))]),
        ),
      )
      expect(entry.dataUrl).toBe(`data:text/html;charset=utf-8;base64,${Buffer.from("<h1>hi</h1>").toString("base64")}`)
      expect(missing._tag).toBe("NotFoundError")
    }),
  )

  it.live("pushes artifact.removed once, whether HinaCode or another harness deletes it", () =>
    Effect.gen(function* () {
      const root = mkdtempSync(join(tmpdir(), "kk-artifacts-"))
      const elsewhere = openArtifactStore(root)
      const ours = yield* Effect.promise(() => elsewhere.publish(page("Ours", "<p>1</p>")))
      const theirs = yield* Effect.promise(() => elsewhere.publish(page("Theirs", "<p>2</p>")))

      const [removals, missing] = yield* withArtifacts(root, (pushes) =>
        Effect.gen(function* () {
          yield* Artifacts.use((artifacts) => artifacts.remove(ours.id))
          yield* Effect.promise(() => elsewhere.remove(theirs.id))
          const pushed = [yield* Queue.take(pushes), yield* Queue.take(pushes)]
          yield* Effect.sleep("200 millis")
          const missing = yield* Effect.flip(Artifacts.use((artifacts) => artifacts.remove(ours.id)))
          return [[...pushed, ...(yield* Queue.clear(pushes))], missing] as const
        }),
      )

      expect(removals).toEqual([
        { type: "artifact.removed", id: ours.id },
        { type: "artifact.removed", id: theirs.id },
      ])
      expect(missing._tag).toBe("NotFoundError")
    }),
  )

  it.live("keeps a document the developer created in one version while they edit it", () =>
    Effect.gen(function* () {
      const root = mkdtempSync(join(tmpdir(), "kk-artifacts-"))
      const saved = yield* withArtifacts(root, () =>
        Artifacts.use((artifacts) =>
          Effect.gen(function* () {
            const created = yield* artifacts.createDocument({ threadId: "t-1", title: "Untitled" })
            return yield* artifacts.saveDocument({
              id: created.id,
              baseRevision: created.revision ?? 0,
              markdown: "Hi",
            })
          }),
        ),
      )
      expect(saved).toEqual({ type: "saved", version: 1, revision: 2 })
    }),
  )

  it.live("creates an empty whiteboard for the developer, and the first drawing saves in the same version", () =>
    Effect.gen(function* () {
      const root = mkdtempSync(join(tmpdir(), "kk-artifacts-"))
      const [created, pushed, empty, saved] = yield* withArtifacts(root, (pushes) =>
        Artifacts.use((artifacts) =>
          Effect.gen(function* () {
            const board = yield* artifacts.createWhiteboard({ threadId: "t-1", title: "Untitled" })
            const current = yield* artifacts.readWhiteboard(board.id)
            return [
              board,
              yield* Queue.take(pushes),
              current,
              yield* artifacts.saveWhiteboard({
                id: board.id,
                baseRevision: current.revision,
                scene: { elements: [{ id: "box", type: "rectangle" }] },
              }),
            ] as const
          }),
        ),
      )

      expect(created).toMatchObject({
        kind: "whiteboard",
        title: "Untitled",
        author: "developer",
        threadId: "t-1",
        entry: "scene.excalidraw",
      })
      expect(pushed).toEqual({ type: "artifact.updated", artifact: created })
      expect(empty).toEqual({ version: 1, revision: 1, scene: { elements: [], files: {} } })
      expect(saved).toEqual({ type: "saved", version: 1, revision: 2 })
    }),
  )

  it.live("stores a pasted image from a data URL and serves it as a document file", () =>
    Effect.gen(function* () {
      const root = mkdtempSync(join(tmpdir(), "kk-artifacts-"))
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
      const [served, invalid, unknown] = yield* withArtifacts(root, () =>
        Artifacts.use((artifacts) =>
          Effect.gen(function* () {
            const { id } = yield* artifacts.createDocument({ threadId: "t-1", title: "Untitled" })
            const dataUrl = `data:image/png;base64,${png.toString("base64")}`
            const { path } = yield* artifacts.addDocumentImage({ id, dataUrl })
            return [
              yield* artifacts.file(id, path),
              yield* Effect.flip(artifacts.addDocumentImage({ id, dataUrl: "not a data url" })),
              yield* Effect.flip(artifacts.addDocumentImage({ id: "gone", dataUrl })),
            ] as const
          }),
        ),
      )
      expect(served?.bytes).toEqual(png)
      expect(served?.type).toBe("image/png")
      expect(invalid._tag).toBe("DocumentImageError")
      expect(unknown._tag).toBe("NotFoundError")
    }),
  )

  it.live("builds and caches previews for pages, documents and whiteboards", () =>
    Effect.gen(function* () {
      const root = mkdtempSync(join(tmpdir(), "kk-artifacts-"))
      const store = openArtifactStore(root)
      const html =
        '<!doctype html><html><head><meta name="description" content="API p95 latency across regions."></head><body><h1>Latency</h1></body></html>'
      const pageArtifact = yield* Effect.promise(() => store.publish(page("Latency", html)))
      const docArtifact = yield* Effect.promise(() =>
        store.publish({ kind: "document", title: "Spec", markdown: "# Spec\n\n> [!NOTE]\n> Summary line.\n" }),
      )
      const boardArtifact = yield* Effect.promise(() =>
        store.publish({
          kind: "whiteboard",
          title: "Flow",
          scene: {
            elements: [
              { id: "a", type: "rectangle", x: 0, y: 0, width: 120, height: 60 },
              { id: "b", type: "ellipse", x: 200, y: 0, width: 120, height: 60 },
              { id: "e", type: "arrow", x: 120, y: 30, start: { id: "a" }, end: { id: "b" } },
            ],
          },
        }),
      )

      let captures = 0
      const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9])
      const capture = () =>
        Effect.sync(() => {
          captures += 1
          return { data: jpeg, mimeType: "image/jpeg" }
        })

      const [firstPage, cachedPage, docPreview, boardPreview, missing] = yield* withArtifacts(root, () =>
        Artifacts.use((artifacts) =>
          Effect.gen(function* () {
            const first = yield* artifacts.artifactPreview(pageArtifact.id, "dark", capture)
            const second = yield* artifacts.artifactPreview(pageArtifact.id, "dark", capture)
            const doc = yield* artifacts.artifactPreview(docArtifact.id, "dark")
            const board = yield* artifacts.artifactPreview(boardArtifact.id, "dark")
            const gone = yield* Effect.flip(artifacts.artifactPreview("missing-id", "dark"))
            return [first, second, doc, board, gone] as const
          }),
        ),
      )

      expect(captures).toBe(1)
      expect(firstPage).toEqual({
        kind: "page",
        dataUrl: `data:image/jpeg;base64,${Buffer.from(jpeg).toString("base64")}`,
        summary: "API p95 latency across regions.",
      })
      expect(cachedPage).toEqual(firstPage)
      expect(docPreview).toMatchObject({
        kind: "document",
        outline: { title: "Spec", lede: "Summary line." },
      })
      expect(boardPreview).toMatchObject({
        kind: "whiteboard",
        elementCount: 3,
      })
      expect(boardPreview.kind === "whiteboard" ? boardPreview.boxes.length : 0).toBe(3)
      expect(missing._tag).toBe("NotFoundError")
    }),
  )

  it.effect("creates, reads, saves with conflict detection, previews, and imports sheets", () =>
    Effect.gen(function* () {
      const root = mkdtempSync(join(tmpdir(), "kk-artifacts-"))
      const csvPath = join(root, "sales.csv")
      yield* Effect.promise(() => writeFile(csvPath, "Region,Sales\nTokyo,1200\nOsaka,900\n", "utf8"))

      const [created, read, saved, stale, preview, imported, missing] = yield* withArtifacts(root, () =>
        Artifacts.use((artifacts) =>
          Effect.gen(function* () {
            const sheet = yield* artifacts.createSheet({ threadId: "t-1", title: "Budget" })
            const current = yield* artifacts.readSheet(sheet.id)
            const nextWorkbook = {
              tabs: [
                {
                  id: "sheet1",
                  name: "Sheet 1",
                  cells: {
                    A1: { input: "Item" },
                    B1: { input: 500 },
                  },
                },
              ],
              activeTab: "sheet1",
            }
            const firstSave = yield* artifacts.saveSheet({
              id: sheet.id,
              baseRevision: current.revision,
              workbook: nextWorkbook,
            })
            const conflictSave = yield* artifacts.saveSheet({
              id: sheet.id,
              baseRevision: current.revision,
              workbook: current.workbook,
            })
            const sheetPreview = yield* artifacts.artifactPreview(sheet.id, "light")
            const importedSheet = yield* artifacts.importSheet({ threadId: "t-1", source: { path: csvPath } })
            const gone = yield* Effect.flip(artifacts.readSheet("missing-sheet"))
            return [sheet, current, firstSave, conflictSave, sheetPreview, importedSheet, gone] as const
          }),
        ),
      )

      expect(created.kind).toBe("sheet")
      expect(read.revision).toBe(1)
      expect(saved).toEqual({ type: "saved", version: 1, revision: 2 })
      expect(stale).toMatchObject({ type: "conflict", revision: 2 })
      expect(preview).toEqual({
        kind: "sheet",
        tabs: [{ name: "Sheet 1", rows: 1, columns: 2 }],
        sample: [["Item", "500"]],
      })
      expect(imported.kind).toBe("sheet")
      expect(imported.title).toBe("sales")
      expect(missing._tag).toBe("NotFoundError")
    }),
  )

  it.live("keeps artifacts.list cached in memory and in sync across local and external changes", () =>
    Effect.gen(function* () {
      const root = mkdtempSync(join(tmpdir(), "kk-artifacts-cache-"))
      const elsewhere = openArtifactStore(root)
      const initial = yield* Effect.promise(() => elsewhere.publish(page("Initial", "<p>0</p>")))

      yield* withArtifacts(root, (pushes) =>
        Artifacts.use((artifacts) =>
          Effect.gen(function* () {
            expect((yield* artifacts.list).map((item) => item.id)).toEqual([initial.id])

            const created = yield* artifacts.createDocument({ threadId: "t-1", title: "Draft" })
            expect((yield* artifacts.list).map((item) => [item.id, item.title])).toContainEqual([created.id, "Draft"])

            yield* artifacts.rename(created.id, "Renamed")
            expect((yield* artifacts.list).find((item) => item.id === created.id)?.title).toBe("Renamed")

            const direct = yield* Effect.promise(() => artifacts.store.publish(page("Direct", "<p>via store</p>")))
            expect((yield* artifacts.list).some((item) => item.id === direct.id)).toBe(true)

            yield* artifacts.remove(direct.id)
            expect((yield* artifacts.list).some((item) => item.id === direct.id)).toBe(false)

            const external = yield* Effect.promise(() => elsewhere.publish(page("External", "<p>ext</p>")))
            let sawExternal = false
            for (let attempt = 0; attempt < 40 && !sawExternal; attempt++) {
              sawExternal = (yield* artifacts.list).some((item) => item.id === external.id)
              if (!sawExternal) yield* Effect.sleep("25 millis")
            }
            expect(sawExternal).toBe(true)

            yield* Effect.promise(() => elsewhere.remove(external.id))
            let sawRemoved = false
            for (let attempt = 0; attempt < 40 && !sawRemoved; attempt++) {
              sawRemoved = !(yield* artifacts.list).some((item) => item.id === external.id)
              if (!sawRemoved) yield* Effect.sleep("25 millis")
            }
            expect(sawRemoved).toBe(true)
            yield* Queue.clear(pushes)
          }),
        ),
      )
    }),
  )

  it.live("keeps rescanning on artifacts.list after a watcher error", () =>
    Effect.gen(function* () {
      const root = mkdtempSync(join(tmpdir(), "kk-artifacts-watcher-err-"))
      const elsewhere = openArtifactStore(root)
      const created = yield* Effect.promise(() => elsewhere.publish(page("Before", "<p>1</p>")))
      const fakeWatcher = Object.assign(new EventEmitter(), {
        close: () => {},
        ref: () => fakeWatcher,
        unref: () => fakeWatcher,
      }) as unknown as FSWatcher
      const watchDir = ((_path: unknown, _opts: unknown, _listener: unknown) => fakeWatcher) as typeof watch

      const pushes = yield* Queue.unbounded<PushEvent>()
      const events = Layer.succeed(Events, { publish: (event) => Queue.offer(pushes, event).pipe(Effect.asVoid) })

      yield* Artifacts.use((artifacts) =>
        Effect.gen(function* () {
          expect((yield* artifacts.list).map((item) => item.title)).toEqual(["Before"])
          fakeWatcher.emit("error", new Error("ENOSPC"))
          yield* Effect.promise(() => elsewhere.rename(created.id, "After first error"))
          expect((yield* artifacts.list).map((item) => item.title)).toEqual(["After first error"])
          yield* Effect.promise(() => elsewhere.rename(created.id, "After second edit"))
          expect((yield* artifacts.list).map((item) => item.title)).toEqual(["After second edit"])
        }),
      ).pipe(Effect.provide(layer(root, { watchDir }).pipe(Layer.provide(events))))
    }),
  )

  it.live("discards a stale in-flight refresh that resolves after a newer rename", () =>
    Effect.gen(function* () {
      const root = mkdtempSync(join(tmpdir(), "kk-artifacts-stale-refresh-"))
      const base = openArtifactStore(root)
      const created = yield* Effect.promise(() => base.publish(page("Old Title", "<p>1</p>")))
      let onWatchEvent: ((event: string, name: string | null) => void) | undefined
      const fakeWatcher = Object.assign(new EventEmitter(), {
        close: () => {},
        ref: () => fakeWatcher,
        unref: () => fakeWatcher,
      }) as unknown as FSWatcher
      const watchDir = ((_path: unknown, _opts: unknown, listener: (event: string, name: string | null) => void) => {
        onWatchEvent = listener
        return fakeWatcher
      }) as typeof watch

      const paused = Promise.withResolvers<void>()
      const reached = Promise.withResolvers<void>()
      let pauseNextGet = false
      const openStore: typeof openArtifactStore = (dir) => {
        const inner = openArtifactStore(dir)
        return {
          ...inner,
          get: async (id) => {
            const value = await inner.get(id)
            if (pauseNextGet && id === created.id) {
              pauseNextGet = false
              reached.resolve()
              await paused.promise
            }
            return value
          },
        }
      }

      const pushes = yield* Queue.unbounded<PushEvent>()
      const events = Layer.succeed(Events, { publish: (event) => Queue.offer(pushes, event).pipe(Effect.asVoid) })

      yield* Artifacts.use((artifacts) =>
        Effect.gen(function* () {
          pauseNextGet = true
          onWatchEvent?.("change", `${created.id}/artifact.json`)
          const firstList = Effect.runPromise(artifacts.list)
          yield* Effect.promise(() => reached.promise)

          yield* artifacts.rename(created.id, "New Title")
          paused.resolve()
          yield* Effect.promise(() => firstList)

          expect((yield* artifacts.list).find((item) => item.id === created.id)?.title).toBe("New Title")
        }),
      ).pipe(Effect.provide(layer(root, { openStore, watchDir }).pipe(Layer.provide(events))))
    }),
  )

  it.live("discards a stale debounced announce that resolves after a full rescan", () =>
    Effect.gen(function* () {
      const root = mkdtempSync(join(tmpdir(), "kk-artifacts-stale-announce-"))
      const elsewhere = openArtifactStore(root)
      const created = yield* Effect.promise(() => elsewhere.publish(page("Old Title", "<p>1</p>")))
      let onWatchEvent: ((event: string, name: string | null) => void) | undefined
      const fakeWatcher = Object.assign(new EventEmitter(), {
        close: () => {},
        ref: () => fakeWatcher,
        unref: () => fakeWatcher,
      }) as unknown as FSWatcher
      const watchDir = ((_path: unknown, _opts: unknown, listener: (event: string, name: string | null) => void) => {
        onWatchEvent = listener
        return fakeWatcher
      }) as typeof watch

      const paused = Promise.withResolvers<void>()
      const reached = Promise.withResolvers<void>()
      let pauseNextGet = false
      const openStore: typeof openArtifactStore = (dir) => {
        const inner = openArtifactStore(dir)
        return {
          ...inner,
          get: async (id) => {
            const value = await inner.get(id)
            if (pauseNextGet && id === created.id) {
              pauseNextGet = false
              reached.resolve()
              await paused.promise
            }
            return value
          },
        }
      }

      const pushes = yield* Queue.unbounded<PushEvent>()
      const events = Layer.succeed(Events, { publish: (event) => Queue.offer(pushes, event).pipe(Effect.asVoid) })

      yield* Artifacts.use((artifacts) =>
        Effect.gen(function* () {
          pauseNextGet = true
          onWatchEvent?.("change", `${created.id}/artifact.json`)
          yield* Effect.promise(() => reached.promise)

          yield* Effect.promise(() => elsewhere.rename(created.id, "Rescanned Title"))
          onWatchEvent?.("change", null)
          expect((yield* artifacts.list).find((item) => item.id === created.id)?.title).toBe("Rescanned Title")

          paused.resolve()
          yield* Effect.sleep("50 millis")
          expect((yield* artifacts.list).find((item) => item.id === created.id)?.title).toBe("Rescanned Title")
        }),
      ).pipe(Effect.provide(layer(root, { openStore, watchDir }).pipe(Layer.provide(events))))
    }),
  )

  it.live("coalesces overlapping full scans and retries when a nameless watch event fires mid-scan", () =>
    Effect.gen(function* () {
      const root = mkdtempSync(join(tmpdir(), "kk-artifacts-rescan-race-"))
      const elsewhere = openArtifactStore(root)
      const created = yield* Effect.promise(() => elsewhere.publish(page("Original", "<p>1</p>")))
      let onWatchEvent: ((event: string, name: string | null) => void) | undefined
      const fakeWatcher = Object.assign(new EventEmitter(), {
        close: () => {},
        ref: () => fakeWatcher,
        unref: () => fakeWatcher,
      }) as unknown as FSWatcher
      const watchDir = ((_path: unknown, _opts: unknown, listener: (event: string, name: string | null) => void) => {
        onWatchEvent = listener
        return fakeWatcher
      }) as typeof watch

      const paused = Promise.withResolvers<void>()
      const reached = Promise.withResolvers<void>()
      let listCalls = 0
      let pauseNextList = false
      const openStore: typeof openArtifactStore = (dir) => {
        const inner = openArtifactStore(dir)
        return {
          ...inner,
          list: async (threadId) => {
            listCalls += 1
            const items = await inner.list(threadId)
            if (pauseNextList) {
              pauseNextList = false
              reached.resolve()
              await paused.promise
            }
            return items
          },
        }
      }

      const pushes = yield* Queue.unbounded<PushEvent>()
      const events = Layer.succeed(Events, { publish: (event) => Queue.offer(pushes, event).pipe(Effect.asVoid) })

      yield* Artifacts.use((artifacts) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => elsewhere.rename(created.id, "First Rename"))
          onWatchEvent?.("change", null)
          pauseNextList = true

          const first = Effect.runPromise(artifacts.list)
          yield* Effect.promise(() => reached.promise)
          const second = Effect.runPromise(artifacts.list)

          yield* Effect.promise(() => elsewhere.rename(created.id, "Second Rename"))
          onWatchEvent?.("change", null)
          paused.resolve()

          const [firstResult, secondResult] = yield* Effect.promise(() => Promise.all([first, second]))
          expect(firstResult.find((item) => item.id === created.id)?.title).toBe("Second Rename")
          expect(secondResult.find((item) => item.id === created.id)?.title).toBe("Second Rename")
          expect(listCalls).toBe(3)
          expect((yield* artifacts.list).find((item) => item.id === created.id)?.title).toBe("Second Rename")
        }),
      ).pipe(Effect.provide(layer(root, { openStore, watchDir }).pipe(Layer.provide(events))))
    }),
  )

  it.live("keeps a watcher-confirmed deletion absent when a concurrent full scan merges", () =>
    Effect.gen(function* () {
      const root = mkdtempSync(join(tmpdir(), "kk-artifacts-exhaust-retries-"))
      const elsewhere = openArtifactStore(root)
      const created = yield* Effect.promise(() => elsewhere.publish(page("Doomed", "<p>1</p>")))
      let onWatchEvent: ((event: string, name: string | null) => void) | undefined
      const fakeWatcher = Object.assign(new EventEmitter(), {
        close: () => {},
        ref: () => fakeWatcher,
        unref: () => fakeWatcher,
      }) as unknown as FSWatcher
      const watchDir = ((_path: unknown, _opts: unknown, listener: (event: string, name: string | null) => void) => {
        onWatchEvent = listener
        return fakeWatcher
      }) as typeof watch

      let scanCount = 0
      const finalScanPaused = Promise.withResolvers<void>()
      const finalScanReached = Promise.withResolvers<void>()
      const openStore: typeof openArtifactStore = (dir) => {
        const inner = openArtifactStore(dir)
        return {
          ...inner,
          list: async (threadId) => {
            const items = await inner.list(threadId)
            if (onWatchEvent !== undefined) {
              scanCount += 1
              if (scanCount <= 3) {
                if (scanCount === 3) onWatchEvent("change", `${created.id}/artifact.json`)
                onWatchEvent("change", null)
              } else if (scanCount === 4) {
                finalScanReached.resolve()
                await finalScanPaused.promise
              }
            }
            return items
          },
        }
      }

      const pushes = yield* Queue.unbounded<PushEvent>()
      const events = Layer.succeed(Events, { publish: (event) => Queue.offer(pushes, event).pipe(Effect.asVoid) })

      yield* Artifacts.use((artifacts) =>
        Effect.gen(function* () {
          onWatchEvent?.("change", null)
          const pendingList = Effect.runPromise(artifacts.list)
          yield* Effect.promise(() => finalScanReached.promise)

          yield* Effect.promise(() => elsewhere.remove(created.id))
          expect(yield* Queue.take(pushes)).toEqual({ type: "artifact.removed", id: created.id })

          finalScanPaused.resolve()

          const listed = yield* Effect.promise(() => pendingList)
          expect(listed.some((item) => item.id === created.id)).toBe(false)
          expect((yield* artifacts.list).some((item) => item.id === created.id)).toBe(false)
        }),
      ).pipe(Effect.provide(layer(root, { openStore, watchDir }).pipe(Layer.provide(events))))
    }),
  )

  it.live("reschedules announce instead of swallowing an update when a full rescan completes mid-read", () =>
    Effect.gen(function* () {
      const root = mkdtempSync(join(tmpdir(), "kk-artifacts-announce-reschedule-"))
      const elsewhere = openArtifactStore(root)
      const created = yield* Effect.promise(() => elsewhere.publish(page("Before", "<p>1</p>")))
      let onWatchEvent: ((event: string, name: string | null) => void) | undefined
      const fakeWatcher = Object.assign(new EventEmitter(), {
        close: () => {},
        ref: () => fakeWatcher,
        unref: () => fakeWatcher,
      }) as unknown as FSWatcher
      const watchDir = ((_path: unknown, _opts: unknown, listener: (event: string, name: string | null) => void) => {
        onWatchEvent = listener
        return fakeWatcher
      }) as typeof watch

      const paused = Promise.withResolvers<void>()
      const reached = Promise.withResolvers<void>()
      let pauseNextGet = false
      const openStore: typeof openArtifactStore = (dir) => {
        const inner = openArtifactStore(dir)
        return {
          ...inner,
          get: async (id) => {
            const value = await inner.get(id)
            if (pauseNextGet && id === created.id) {
              pauseNextGet = false
              reached.resolve()
              await paused.promise
            }
            return value
          },
        }
      }

      const pushes = yield* Queue.unbounded<PushEvent>()
      const events = Layer.succeed(Events, { publish: (event) => Queue.offer(pushes, event).pipe(Effect.asVoid) })

      yield* Artifacts.use((artifacts) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => elsewhere.rename(created.id, "After"))
          pauseNextGet = true
          onWatchEvent?.("change", `${created.id}/artifact.json`)
          yield* Effect.promise(() => reached.promise)

          onWatchEvent?.("change", null)
          expect((yield* artifacts.list).find((item) => item.id === created.id)?.title).toBe("After")

          paused.resolve()
          const pushed = yield* Queue.take(pushes).pipe(Effect.timeoutOption("500 millis"))
          expect(pushed._tag).toBe("Some")
          if (pushed._tag === "Some") {
            expect(pushed.value).toMatchObject({
              type: "artifact.updated",
              artifact: { id: created.id, title: "After" },
            })
          }
        }),
      ).pipe(Effect.provide(layer(root, { openStore, watchDir }).pipe(Layer.provide(events))))
    }),
  )
})
