import { randomUUID } from "node:crypto"
import { watch } from "node:fs"
import { mkdir, readdir, readFile, rename as renameFile, rm, stat, writeFile } from "node:fs/promises"
import { basename, extname, join } from "node:path"
import {
  ArtifactConflictError,
  ArtifactDataConflictError,
  ArtifactError,
  type ArtifactStore,
  type DataWrite,
  DOCUMENT_ENTRY,
  EMPTY_WORKBOOK,
  isArtifactId,
  MAX_ARTIFACT_BYTES,
  openArtifactStore,
  parseScene,
  parseWorkbook,
  type PublishInput,
  SHEET_ENTRY,
  WHITEBOARD_ENTRY,
  workbookFromCsv,
  workbookFromXlsx,
} from "@hinacode/artifacts"
import { Context, Effect, Layer, Schema } from "effect"
import type {
  Artifact,
  ArtifactPreview,
  ArtifactRecord,
  DataReadRequest,
  DataWriteRequest,
  DataWriteResult,
  DocumentContent,
  DocumentSaveResult,
  SheetContent,
  SheetSaveResult,
  SheetWorkbook,
  WhiteboardContent,
  WhiteboardSaveResult,
  WhiteboardScene,
} from "../../shared/artifact.ts"
import type { FileSource } from "../../shared/contract.ts"
import { documentOutline } from "../../shared/documentOutline.ts"
import { pageSummary } from "../../shared/pageSummary.ts"
import { sheetPreview } from "../../shared/sheetThumbnail.ts"
import { whiteboardPreview } from "../../shared/whiteboardThumbnail.ts"
import type { ArtifactScreenshot } from "./ArtifactInspector.ts"
import { decodeDataUrl } from "./Attachments.ts"
import { NotFoundError } from "./errors.ts"
import { Events } from "./Events.ts"

const MANIFEST = "artifact.json"
const FEEDBACK = "feedback.json"
const DATA = "data.json"
const ANNOUNCE_DEBOUNCE_MS = 50

export class DocumentImageError extends Schema.TaggedError<DocumentImageError>()("DocumentImageError", {
  message: Schema.String,
}) {}

export class ArtifactDataError extends Schema.TaggedError<ArtifactDataError>()("ArtifactDataError", {
  message: Schema.String,
}) {}

export class SheetImportError extends Schema.TaggedError<SheetImportError>()("SheetImportError", {
  message: Schema.String,
}) {}

type ArtifactFileBytes = { readonly bytes: Uint8Array<ArrayBuffer>; readonly type: string }

export class Artifacts extends Context.Service<
  Artifacts,
  {
    readonly store: ArtifactStore
    readonly list: Effect.Effect<ReadonlyArray<Artifact>>
    readonly file: (id: string, path: string) => Effect.Effect<ArtifactFileBytes | null>
    readonly preview: (id: string, path: string) => Effect.Effect<{ readonly dataUrl: string }, NotFoundError>
    readonly artifactPreview: (
      id: string,
      scheme: "light" | "dark",
      capture?: (entry: string) => Effect.Effect<ArtifactScreenshot | null>,
    ) => Effect.Effect<ArtifactPreview, NotFoundError>
    readonly remove: (id: string) => Effect.Effect<void, NotFoundError>
    readonly readDocument: (id: string) => Effect.Effect<DocumentContent, NotFoundError>
    readonly saveDocument: (input: {
      readonly id: string
      readonly baseRevision: number
      readonly markdown: string
    }) => Effect.Effect<DocumentSaveResult, NotFoundError>
    readonly createDocument: (input: { readonly threadId: string; readonly title: string }) => Effect.Effect<Artifact>
    readonly createWhiteboard: (input: { readonly threadId: string; readonly title: string }) => Effect.Effect<Artifact>
    readonly readWhiteboard: (id: string) => Effect.Effect<WhiteboardContent, NotFoundError>
    readonly saveWhiteboard: (input: {
      readonly id: string
      readonly baseRevision: number
      readonly scene: WhiteboardScene
    }) => Effect.Effect<WhiteboardSaveResult, NotFoundError>
    readonly createSheet: (input: { readonly threadId: string; readonly title: string }) => Effect.Effect<Artifact>
    readonly importSheet: (input: {
      readonly threadId: string
      readonly source: FileSource
      readonly title?: string
    }) => Effect.Effect<Artifact, SheetImportError>
    readonly readSheet: (id: string) => Effect.Effect<SheetContent, NotFoundError>
    readonly saveSheet: (input: {
      readonly id: string
      readonly baseRevision: number
      readonly workbook: SheetWorkbook
    }) => Effect.Effect<SheetSaveResult, NotFoundError>
    readonly rename: (id: string, title: string) => Effect.Effect<Artifact, NotFoundError>
    readonly addDocumentImage: (input: {
      readonly id: string
      readonly dataUrl: string
    }) => Effect.Effect<{ readonly path: string }, NotFoundError | DocumentImageError>
    readonly readData: (
      input: DataReadRequest,
    ) => Effect.Effect<ReadonlyArray<ArtifactRecord>, NotFoundError | ArtifactDataError>
    readonly writeData: (input: DataWriteRequest) => Effect.Effect<DataWriteResult, NotFoundError | ArtifactDataError>
  }
>()("hinacode/Artifacts") {}

const ownerOf = (name: string | null, expected: string) => {
  const [id = "", file, ...rest] = name?.split(/[\\/]/) ?? []
  return file === expected && rest.length === 0 && isArtifactId(id) ? id : undefined
}

const topLevelArtifactId = (name: string | null) => {
  if (name === null) return undefined
  const [id = "", ...rest] = name.split(/[\\/]/)
  return rest.length === 0 && isArtifactId(id) ? id : undefined
}

const previewFileName = (version: number, scheme: "light" | "dark") => `.preview-v${version}-${scheme}.jpg`

const make = (
  root: string,
  options: { readonly openStore?: typeof openArtifactStore; readonly watchDir?: typeof watch } = {},
) =>
  Effect.gen(function* () {
    const events = yield* Events
    const rawStore = (options.openStore ?? openArtifactStore)(root)
    const watchDir = options.watchDir ?? watch
    const manifests = new Map<string, Artifact>()
    const dirtyIds = new Set<string>()
    const versions = new Map<string, number>()
    let globalVersion = 0
    let fullInvalidation = 0
    let watcherHealthy = false
    let cacheValid = false
    const announced = new Map<string, string>()
    const timers = new Map<string, ReturnType<typeof setTimeout>>()
    const capturing = new Map<string, Promise<string | null>>()

    const bumpVersion = (id: string) => {
      globalVersion += 1
      const next = (versions.get(id) ?? 0) + 1
      versions.set(id, next)
      return next
    }

    const snapshotVersion = (id: string) => ({ full: fullInvalidation, id: versions.get(id) ?? 0 })

    const versionMatches = (id: string, snapshot: { readonly full: number; readonly id: number }) =>
      fullInvalidation === snapshot.full && (versions.get(id) ?? 0) === snapshot.id

    const rememberManifest = (artifact: Artifact) => {
      bumpVersion(artifact.id)
      manifests.set(artifact.id, artifact)
      dirtyIds.delete(artifact.id)
    }

    const forgetManifest = (id: string) => {
      bumpVersion(id)
      manifests.delete(id)
      dirtyIds.delete(id)
    }

    const store: ArtifactStore = {
      ...rawStore,
      publish: async (input) => {
        const artifact = await rawStore.publish(input)
        rememberManifest(artifact)
        return artifact
      },
      rename: async (id, title) => {
        const artifact = await rawStore.rename(id, title)
        rememberManifest(artifact)
        return artifact
      },
      remove: async (id) => {
        const removed = await rawStore.remove(id)
        if (removed) forgetManifest(id)
        return removed
      },
    }

    const forget = (id: string, expected?: { readonly full: number; readonly id: number }) => {
      if (expected !== undefined) {
        if (!versionMatches(id, expected)) return
        bumpVersion(id)
        manifests.delete(id)
        dirtyIds.delete(id)
      } else {
        forgetManifest(id)
      }
      if (announced.delete(id)) Effect.runFork(events.publish({ type: "artifact.removed", id }))
    }

    const announce = async (id: string) => {
      const expected = snapshotVersion(id)
      const artifact = await rawStore.get(id)
      if (!versionMatches(id, expected)) {
        if ((versions.get(id) ?? 0) === expected.id) schedule(id, () => void announce(id))
        return
      }
      if (artifact === null) return forget(id, expected)
      manifests.set(artifact.id, artifact)
      dirtyIds.delete(artifact.id)
      if (announced.get(id) === artifact.updatedAt) return
      announced.set(id, artifact.updatedAt)
      Effect.runFork(events.publish({ type: "artifact.updated", artifact }))
    }

    const schedule = (key: string, action: () => void) => {
      clearTimeout(timers.get(key))
      timers.set(
        key,
        setTimeout(() => {
          timers.delete(key)
          action()
        }, ANNOUNCE_DEBOUNCE_MS),
      )
    }

    const watchRoot = Effect.promise(async () => {
      await mkdir(root, { recursive: true })
      const initial = await rawStore.list()
      for (const artifact of initial) {
        manifests.set(artifact.id, artifact)
        announced.set(artifact.id, artifact.updatedAt)
      }
      const watcher = watchDir(root, { recursive: true }, (_event, name) => {
        if (name === null) {
          fullInvalidation += 1
          globalVersion += 1
          cacheValid = false
          return
        }
        const manifest = ownerOf(name, MANIFEST) ?? topLevelArtifactId(name)
        if (manifest !== undefined) {
          bumpVersion(manifest)
          dirtyIds.add(manifest)
          schedule(manifest, () => void announce(manifest))
        }
        const feedback = ownerOf(name, FEEDBACK)
        if (feedback !== undefined) {
          schedule(`${feedback}/${FEEDBACK}`, () =>
            Effect.runFork(events.publish({ type: "artifact.feedback", id: feedback })),
          )
        }
        const data = ownerOf(name, DATA)
        if (data !== undefined) {
          schedule(`${data}/${DATA}`, () => Effect.runFork(events.publish({ type: "artifact.data", id: data })))
        }
      })
      watcher.on("error", (cause) => {
        watcherHealthy = false
        fullInvalidation += 1
        globalVersion += 1
        cacheValid = false
        Effect.runFork(Effect.logWarning("stopped watching artifacts", root, cause))
      })
      watcherHealthy = true
      cacheValid = true
      return watcher
    })

    const watcher = yield* watchRoot.pipe(
      Effect.catchDefect((cause) => Effect.as(Effect.logWarning("cannot watch artifacts", root, cause), null)),
    )

    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        watcher?.close()
        for (const timer of timers.values()) clearTimeout(timer)
      }),
    )

    const file = (id: string, path: string) =>
      Effect.promise(async () => {
        if (path !== "") return store.file(id, path)
        const artifact = await store.get(id)
        return artifact === null ? null : store.file(id, artifact.entry)
      })

    const preview = (id: string, path: string) =>
      Effect.flatMap(file(id, path), (found) =>
        found === null
          ? Effect.fail(new NotFoundError({ entity: "artifact", id: `${id}/${path}` }))
          : Effect.succeed({
              dataUrl: `data:${found.type.replaceAll(" ", "")};base64,${Buffer.from(found.bytes).toString("base64")}`,
            }),
      )

    const readCachedPreview = async (id: string, version: number, scheme: "light" | "dark") => {
      try {
        const bytes = await readFile(join(root, id, previewFileName(version, scheme)))
        if (bytes.byteLength === 0) return null
        return `data:image/jpeg;base64,${bytes.toString("base64")}`
      } catch {
        return null
      }
    }

    const writeCachedPreview = async (id: string, version: number, scheme: "light" | "dark", data: Uint8Array) => {
      if (data.byteLength === 0) return
      const latest = await store.get(id)
      if (latest === null || latest.version !== version) return
      const directory = join(root, id)
      const fileName = previewFileName(version, scheme)
      const target = join(directory, fileName)
      const temporary = join(directory, `${fileName}.${randomUUID()}.tmp`)
      try {
        await writeFile(temporary, data)
        await renameFile(temporary, target)
      } catch (error) {
        await rm(temporary, { force: true }).catch(() => undefined)
        throw error
      }
      const entries = await readdir(directory).catch(() => [])
      await Promise.all(
        entries
          .filter((name) => {
            const match = /^\.preview-v(\d+)-(?:light|dark)\.jpg$/.exec(name)
            return match !== null && Number(match[1]) < version
          })
          .map((name) => rm(join(directory, name), { force: true })),
      )
    }

    const artifactPreview = (
      id: string,
      scheme: "light" | "dark",
      capture?: (entry: string) => Effect.Effect<ArtifactScreenshot | null>,
    ): Effect.Effect<ArtifactPreview, NotFoundError> =>
      Effect.gen(function* () {
        const current = yield* Effect.promise(() => store.get(id))
        if (current === null) return yield* new NotFoundError({ entity: "artifact", id })
        if (current.kind === "document") {
          const found = yield* Effect.promise(() => store.file(id, DOCUMENT_ENTRY))
          const markdown = found === null ? "" : new TextDecoder().decode(found.bytes)
          return { kind: "document", outline: documentOutline(markdown) }
        }
        if (current.kind === "whiteboard") {
          const found = yield* Effect.promise(() => store.file(id, WHITEBOARD_ENTRY))
          const scene = found === null ? null : parseScene(new TextDecoder().decode(found.bytes))
          const { boxes, elementCount } = whiteboardPreview(scene?.elements ?? [])
          return { kind: "whiteboard", boxes, elementCount }
        }
        if (current.kind === "sheet") {
          const found = yield* Effect.promise(() => store.file(id, SHEET_ENTRY))
          const workbook = found === null ? null : parseWorkbook(new TextDecoder().decode(found.bytes))
          const { tabs, sample } = sheetPreview(workbook ?? EMPTY_WORKBOOK)
          return { kind: "sheet", tabs, sample }
        }
        const entryFile = yield* Effect.promise(() => store.file(id, current.entry))
        const summary = entryFile === null ? null : pageSummary(new TextDecoder().decode(entryFile.bytes))
        const cached = yield* Effect.promise(() => readCachedPreview(id, current.version, scheme))
        if (cached !== null || capture === undefined) return { kind: "page", dataUrl: cached, summary }
        const cacheKey = `${id}:v${current.version}:${scheme}`
        const existing = capturing.get(cacheKey)
        if (existing !== undefined) {
          return { kind: "page", dataUrl: yield* Effect.promise(() => existing), summary }
        }
        const captured = Effect.runPromise(
          capture(current.entry).pipe(
            Effect.flatMap((shot) => {
              if (shot === null || shot.data.byteLength === 0) return Effect.succeed(null)
              const dataUrl = `data:${shot.mimeType};base64,${Buffer.from(shot.data).toString("base64")}`
              return Effect.promise(() =>
                writeCachedPreview(id, current.version, scheme, shot.data).catch(() => undefined),
              ).pipe(Effect.as(dataUrl))
            }),
            Effect.catch(() => Effect.succeed(null)),
          ),
        )
          .catch(() => null)
          .finally(() => {
            if (capturing.get(cacheKey) === captured) capturing.delete(cacheKey)
          })
        capturing.set(cacheKey, captured)
        return { kind: "page", dataUrl: yield* Effect.promise(() => captured), summary }
      })

    const remove = (id: string) =>
      Effect.flatMap(
        Effect.promise(() => store.remove(id)),
        (removed) =>
          removed ? Effect.sync(() => forget(id)) : Effect.fail(new NotFoundError({ entity: "artifact", id })),
      )

    const readDocument = (id: string) =>
      Effect.flatMap(
        Effect.promise(() => store.file(id, DOCUMENT_ENTRY)),
        (found) =>
          found === null || found.kind !== "document"
            ? Effect.fail(new NotFoundError({ entity: "document", id }))
            : Effect.succeed({
                version: found.version,
                revision: found.revision,
                markdown: new TextDecoder().decode(found.bytes),
              }),
      )

    const saveDocument = ({ id, baseRevision, markdown }: { id: string; baseRevision: number; markdown: string }) =>
      Effect.gen(function* () {
        const current = yield* Effect.promise(() => store.get(id))
        if (current === null || current.kind !== "document") return yield* new NotFoundError({ entity: "document", id })
        const saved = yield* Effect.tryPromise({
          try: () => store.publish({ kind: "document", id, markdown, baseRevision, author: "developer" }),
          catch: (cause) => cause,
        }).pipe(
          Effect.map(({ version, revision }): DocumentSaveResult => ({ type: "saved", version, revision })),
          Effect.catch((cause) =>
            cause instanceof ArtifactConflictError
              ? Effect.map(readDocument(id), (latest): DocumentSaveResult => ({ type: "conflict", ...latest }))
              : Effect.die(cause),
          ),
        )
        return saved
      })

    const readWhiteboard = (id: string) =>
      Effect.flatMap(
        Effect.promise(() => store.file(id, WHITEBOARD_ENTRY)),
        (found) => {
          const scene = found?.kind === "whiteboard" ? parseScene(new TextDecoder().decode(found.bytes)) : null
          return found === null || scene === null
            ? Effect.fail(new NotFoundError({ entity: "whiteboard", id }))
            : Effect.succeed({ version: found.version, revision: found.revision, scene })
        },
      )

    const saveWhiteboard = ({
      id,
      baseRevision,
      scene,
    }: {
      id: string
      baseRevision: number
      scene: WhiteboardScene
    }) =>
      Effect.gen(function* () {
        const current = yield* Effect.promise(() => store.get(id))
        if (current === null || current.kind !== "whiteboard") {
          return yield* new NotFoundError({ entity: "whiteboard", id })
        }
        return yield* Effect.tryPromise({
          try: () =>
            store.publish({
              kind: "whiteboard",
              id,
              scene: { ...scene, elements: [...scene.elements] },
              baseRevision,
              author: "developer",
            }),
          catch: (cause) => cause,
        }).pipe(
          Effect.map(({ version, revision }): WhiteboardSaveResult => ({ type: "saved", version, revision })),
          Effect.catch((cause) =>
            cause instanceof ArtifactConflictError
              ? Effect.map(readWhiteboard(id), (latest): WhiteboardSaveResult => ({ type: "conflict", ...latest }))
              : Effect.die(cause),
          ),
        )
      })

    const create = (input: PublishInput) =>
      Effect.tap(
        Effect.promise(() => store.publish(input)),
        (created) => Effect.promise(() => announce(created.id)),
      )

    const createDocument = ({ threadId, title }: { threadId: string; title: string }) =>
      create({ kind: "document", title, markdown: "", threadId, author: "developer" })

    const createWhiteboard = ({ threadId, title }: { threadId: string; title: string }) =>
      create({ kind: "whiteboard", title, scene: { elements: [] }, threadId, author: "developer" })

    const readSheet = (id: string) =>
      Effect.flatMap(
        Effect.promise(() => store.file(id, SHEET_ENTRY)),
        (found) => {
          const workbook = found?.kind === "sheet" ? parseWorkbook(new TextDecoder().decode(found.bytes)) : null
          return found === null || workbook === null
            ? Effect.fail(new NotFoundError({ entity: "sheet", id }))
            : Effect.succeed({ version: found.version, revision: found.revision, workbook })
        },
      )

    const saveSheet = ({ id, baseRevision, workbook }: { id: string; baseRevision: number; workbook: SheetWorkbook }) =>
      Effect.gen(function* () {
        const current = yield* Effect.promise(() => store.get(id))
        if (current === null || current.kind !== "sheet") {
          return yield* new NotFoundError({ entity: "sheet", id })
        }
        return yield* Effect.tryPromise({
          try: () =>
            store.publish({
              kind: "sheet",
              id,
              workbook,
              baseRevision,
              author: "developer",
            }),
          catch: (cause) => cause,
        }).pipe(
          Effect.map(({ version, revision }): SheetSaveResult => ({ type: "saved", version, revision })),
          Effect.catch((cause) =>
            cause instanceof ArtifactConflictError
              ? Effect.map(readSheet(id), (latest): SheetSaveResult => ({ type: "conflict", ...latest }))
              : Effect.die(cause),
          ),
        )
      })

    const createSheet = ({ threadId, title }: { threadId: string; title: string }) =>
      create({ kind: "sheet", title, workbook: EMPTY_WORKBOOK, threadId, author: "developer" })

    const importFailed = (cause: unknown) =>
      new SheetImportError({ message: cause instanceof Error ? cause.message : String(cause) })

    const importedFile = async (source: FileSource) => {
      const name = "path" in source ? basename(source.path) : source.name
      const tooLarge = `${name} is too large. A spreadsheet holds at most ${MAX_ARTIFACT_BYTES / 1024 / 1024} MB.`
      if ("path" in source) {
        const file = await stat(source.path)
        if (!file.isFile()) throw new Error(`${name} is not a file.`)
        if (file.size > MAX_ARTIFACT_BYTES) throw new Error(tooLarge)
        return { name, bytes: await readFile(source.path) }
      }
      const bytes = decodeDataUrl(source.dataUrl)?.data
      if (bytes === undefined) throw new Error(`${name} is not a base64 data URL.`)
      if (bytes.byteLength > MAX_ARTIFACT_BYTES) throw new Error(tooLarge)
      return { name, bytes }
    }

    const importSheet = ({ threadId, source, title }: { threadId: string; source: FileSource; title?: string }) =>
      Effect.tryPromise({
        try: async () => {
          const { name, bytes } = await importedFile(source)
          const extension = extname(name).toLowerCase()
          if (extension !== ".xlsx" && extension !== ".csv") throw new Error(`${name} is not an .xlsx or .csv file.`)
          const fileTitle = basename(name, extname(name)).trim() || "Spreadsheet"
          const workbook =
            extension === ".xlsx"
              ? await workbookFromXlsx(bytes)
              : workbookFromCsv(new TextDecoder("utf-8", { fatal: true }).decode(bytes), fileTitle)
          return store.publish({
            kind: "sheet",
            title: title?.trim() || fileTitle,
            workbook,
            threadId,
            author: "developer",
          })
        },
        catch: importFailed,
      }).pipe(Effect.tap((created) => Effect.promise(() => announce(created.id))))

    const rename = (id: string, title: string) =>
      Effect.flatMap(
        Effect.promise(() => store.get(id)),
        (found) =>
          found === null
            ? Effect.fail(new NotFoundError({ entity: "artifact", id }))
            : Effect.tap(
                Effect.promise(() => store.rename(id, title)),
                () => Effect.promise(() => announce(id)),
              ),
      )

    const addDocumentImage = ({ id, dataUrl }: { id: string; dataUrl: string }) =>
      Effect.gen(function* () {
        const decoded = decodeDataUrl(dataUrl)
        if (decoded === undefined) {
          return yield* new DocumentImageError({ message: "The pasted image is not a base64 data URL." })
        }
        const current = yield* Effect.promise(() => store.get(id))
        if (current === null) return yield* new NotFoundError({ entity: "document", id })
        const path = yield* Effect.tryPromise({
          try: () => store.addDocumentImage(id, { bytes: decoded.data, type: decoded.mime }),
          catch: (cause) => cause,
        }).pipe(
          Effect.catch((cause) =>
            cause instanceof ArtifactError
              ? Effect.fail(new DocumentImageError({ message: cause.message }))
              : Effect.die(cause),
          ),
        )
        return { path }
      })

    const onPage = <A>(id: string, run: () => Promise<A>) =>
      Effect.gen(function* () {
        if ((yield* Effect.promise(() => store.get(id))) === null) {
          return yield* new NotFoundError({ entity: "artifact", id })
        }
        return yield* Effect.tryPromise({ try: run, catch: (cause) => cause }).pipe(
          Effect.catch((cause) =>
            cause instanceof ArtifactError
              ? Effect.fail(new ArtifactDataError({ message: cause.message }))
              : Effect.die(cause),
          ),
        )
      })

    const readData = ({ id, ...filter }: DataReadRequest) => onPage(id, () => store.readData(id, filter))

    const writeData = ({ id, ...write }: DataWriteRequest) =>
      onPage(id, async (): Promise<DataWriteResult> => {
        try {
          const record = await store.writeData(id, write as DataWrite)
          return record === null ? { type: "removed" } : { type: "written", record }
        } catch (error) {
          if (error instanceof ArtifactDataConflictError) return { type: "conflict", current: error.current }
          throw error
        }
      })

    let rescanInFlight: Promise<ReadonlyArray<Artifact>> | null = null
    const MAX_RESCAN_RETRIES = 3

    const runFullScan = async (): Promise<ReadonlyArray<Artifact>> => {
      for (let attempt = 0; ; attempt++) {
        const startGlobal = globalVersion
        const startFull = fullInvalidation
        const startVersions = new Map(versions)
        const items = await rawStore.list()
        if (fullInvalidation !== startFull && attempt < MAX_RESCAN_RETRIES) continue
        if (globalVersion === startGlobal && fullInvalidation === startFull) {
          fullInvalidation += 1
          manifests.clear()
          dirtyIds.clear()
          for (const artifact of items) manifests.set(artifact.id, artifact)
          cacheValid = watcherHealthy
          return items
        }
        const seen = new Set(items.map((item) => item.id))
        for (const id of manifests.keys()) {
          if (!seen.has(id) && (versions.get(id) ?? 0) === (startVersions.get(id) ?? 0)) manifests.delete(id)
        }
        for (const artifact of items) {
          if ((versions.get(artifact.id) ?? 0) === (startVersions.get(artifact.id) ?? 0)) {
            manifests.set(artifact.id, artifact)
          }
        }
        return [...manifests.values()].toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      }
    }

    const fullScan = () => {
      if (rescanInFlight !== null) return rescanInFlight
      const pending = runFullScan().finally(() => {
        if (rescanInFlight === pending) rescanInFlight = null
      })
      rescanInFlight = pending
      return pending
    }

    const list = Effect.promise(async (): Promise<ReadonlyArray<Artifact>> => {
      if (!cacheValid || rescanInFlight !== null) return fullScan()
      if (dirtyIds.size > 0) {
        const pending = [...dirtyIds].map((id) => [id, snapshotVersion(id)] as const)
        dirtyIds.clear()
        const refreshed = await Promise.all(
          pending.map(async ([id, expected]) => [id, expected, await rawStore.get(id)] as const),
        )
        for (const [id, expected, artifact] of refreshed) {
          if (!versionMatches(id, expected)) continue
          if (artifact === null) manifests.delete(id)
          else manifests.set(id, artifact)
        }
      }
      return [...manifests.values()].toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    })

    return Artifacts.of({
      store,
      list,
      file,
      preview,
      artifactPreview,
      remove,
      readDocument,
      saveDocument,
      createDocument,
      createWhiteboard,
      readWhiteboard,
      saveWhiteboard,
      createSheet,
      importSheet,
      readSheet,
      saveSheet,
      rename,
      addDocumentImage,
      readData,
      writeData,
    })
  })

export const layer = (
  root: string,
  options?: { readonly openStore?: typeof openArtifactStore; readonly watchDir?: typeof watch },
) => Layer.effect(Artifacts, make(root, options))
