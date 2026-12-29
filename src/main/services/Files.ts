import { type Dirent, watch as watchFs } from "node:fs"
import {
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename as renameFs,
  rm,
  stat,
  writeFile,
} from "node:fs/promises"
import { isAbsolute, join } from "node:path"
import { Context, Effect, Layer, Schema } from "effect"
import { SqlClient, SqlSchema } from "effect/sql"
import {
  type ChangedFileStatus,
  chatFolder,
  type FsEntry,
  type FsEntryKind,
  type FsFileContent,
} from "../../shared/domain.ts"
import { mimeOf } from "../../shared/media.ts"
import { isInside } from "../security.ts"
import { type FolderMissingError, type PersistenceError, persistence } from "./errors.ts"
import { Events } from "./Events.ts"
import { Git, parseNameStatus } from "./Git.ts"
import { makeRequireFolder } from "./workspace.ts"

const reasons = {
  unknownRoot: "is not a project root, worktree or chat folder",
  outsideRoot: "is not inside",
  unreadable: "cannot be read in",
  unwritable: "cannot be written in",
  tooLarge: "is too large to preview from",
  exists: "already exists in",
} as const

const MAX_PREVIEW_BYTES = 6 * 1024 * 1024
export const CHUNK_BYTES = 4 * 1024 * 1024

export class FsAccessError extends Schema.TaggedError<FsAccessError>()("FsAccessError", {
  root: Schema.String,
  path: Schema.String,
  reason: Schema.Literals(["unknownRoot", "outsideRoot", "unreadable", "unwritable", "tooLarge", "exists"]),
}) {
  override get message(): string {
    return this.reason === "unknownRoot"
      ? `${this.root} ${reasons.unknownRoot}`
      : `"${this.path}" ${reasons[this.reason]} ${this.root}`
  }
}

export class FsWriteConflict extends Schema.TaggedError<FsWriteConflict>()("FsWriteConflict", {
  root: Schema.String,
  path: Schema.String,
}) {
  override get message(): string {
    return `"${this.path}" changed on disk`
  }
}

export class Files extends Context.Service<
  Files,
  {
    readonly list: (
      root: string,
      path: string,
    ) => Effect.Effect<ReadonlyArray<FsEntry>, FsAccessError | FolderMissingError | PersistenceError>
    readonly resolve: (
      root: string,
      path: string,
    ) => Effect.Effect<string, FsAccessError | FolderMissingError | PersistenceError>
    readonly read: (
      root: string,
      path: string,
    ) => Effect.Effect<FsFileContent, FsAccessError | FolderMissingError | PersistenceError>
    readonly preview: (
      root: string,
      path: string,
    ) => Effect.Effect<{ readonly dataUrl: string }, FsAccessError | FolderMissingError | PersistenceError>
    readonly readChunk: (
      root: string,
      path: string,
      offset: number,
      length?: number,
    ) => Effect.Effect<
      { readonly data: string; readonly size: number },
      FsAccessError | FolderMissingError | PersistenceError
    >
    readonly write: (
      root: string,
      path: string,
      content: string,
      expected: string | null,
    ) => Effect.Effect<void, FsAccessError | FolderMissingError | FsWriteConflict | PersistenceError>
    readonly create: (
      root: string,
      path: string,
      kind: "file" | "dir",
    ) => Effect.Effect<void, FsAccessError | FolderMissingError | PersistenceError>
    readonly rename: (
      root: string,
      from: string,
      to: string,
    ) => Effect.Effect<void, FsAccessError | FolderMissingError | PersistenceError>
    readonly remove: (
      root: string,
      path: string,
    ) => Effect.Effect<void, FsAccessError | FolderMissingError | PersistenceError>
    readonly watch: (
      root: string,
      paths: ReadonlyArray<string>,
    ) => Effect.Effect<void, FsAccessError | FolderMissingError | PersistenceError>
  }
>()("hinacode/Files") {}

const WATCH_DEBOUNCE_MS = 100

export const MAX_READ_BYTES = 1024 * 1024

const BINARY_SNIFF_BYTES = 8000

const readStart = async (file: string): Promise<FsFileContent> => {
  const handle = await open(file, "r")
  try {
    const buffer = Buffer.alloc(MAX_READ_BYTES + 1)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    const bytes = buffer.subarray(0, Math.min(bytesRead, MAX_READ_BYTES))
    const truncated = bytesRead > MAX_READ_BYTES
    if (bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0)) return { content: "", truncated, binary: true }
    return { content: bytes.toString("utf8"), truncated, binary: false }
  } finally {
    await handle.close()
  }
}

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true })

const byKindThenName = (a: FsEntry, b: FsEntry) =>
  Number(b.kind === "dir") - Number(a.kind === "dir") || collator.compare(a.name, b.name) || (a.name < b.name ? -1 : 1)

const kindOf = (dirent: Dirent): FsEntryKind => {
  if (dirent.isSymbolicLink()) return "symlink"
  return dirent.isDirectory() ? "dir" : "file"
}

const childPath = (parent: string, name: string) => (parent === "" ? name : `${parent}/${name}`)

const porcelainStatus = (code: string): ChangedFileStatus => {
  if (code === "??") return "untracked"
  if (code.includes("U") || code === "DD" || code === "AA") return "conflict"
  if (code.startsWith("A")) return "added"
  if (code.includes("D")) return "deleted"
  return "modified"
}

const summarize = (statuses: ReadonlyArray<ChangedFileStatus>): ChangedFileStatus | null => {
  const [first] = statuses
  if (first === undefined) return null
  if (statuses.includes("conflict")) return "conflict"
  return first !== "deleted" && statuses.every((status) => status === first) ? first : "modified"
}

const statusOf = (path: string, changed: ReadonlyMap<string, ChangedFileStatus>) => {
  const below = `${path}/`
  const statuses: Array<ChangedFileStatus> = []
  for (const [changedPath, status] of changed) {
    const untrackedAbove = changedPath.endsWith("/") && path.startsWith(changedPath)
    if (changedPath === path || changedPath.startsWith(below) || untrackedAbove) statuses.push(status)
  }
  return summarize(statuses)
}

const isIgnored = (path: string, ignored: ReadonlyArray<string>) =>
  ignored.some(
    (ignoredPath) => ignoredPath === path || (ignoredPath.endsWith("/") && `${path}/`.startsWith(ignoredPath)),
  )

const relativeSegments = (root: string, path: string) => {
  const segments = path === "" ? [] : path.split("/")
  return isAbsolute(path) || segments.some((segment) => segment === "" || segment === "." || segment === "..")
    ? Effect.fail(new FsAccessError({ root, path, reason: "outsideRoot" }))
    : Effect.succeed(segments)
}

const resolveInside = (root: string, path: string) =>
  Effect.gen(function* () {
    const segments = yield* relativeSegments(root, path)
    const [realRoot, target] = yield* Effect.tryPromise({
      try: () => Promise.all([realpath(root), realpath(join(root, ...segments))]),
      catch: () => new FsAccessError({ root, path, reason: "unreadable" }),
    })
    if (!isInside(realRoot, target)) return yield* new FsAccessError({ root, path, reason: "outsideRoot" })
    return target
  })

const failureReason = (error: unknown): FsAccessError["reason"] => {
  const code = (error as NodeJS.ErrnoException).code
  if (code === "EEXIST") return "exists"
  return code === "ENOENT" ? "unreadable" : "unwritable"
}

const mutate = (root: string, path: string, operation: () => Promise<unknown>) =>
  Effect.tryPromise({
    try: operation,
    catch: (error) => new FsAccessError({ root, path, reason: failureReason(error) }),
  }).pipe(Effect.asVoid)

const sameEntry = async (a: string, b: string) => {
  const [first, second] = await Promise.all([lstat(a), lstat(b).catch(() => null)])
  return second === null ? null : first.ino === second.ino && first.dev === second.dev
}

const readEntries = (root: string, path: string, dir: string) =>
  Effect.tryPromise({
    try: () => readdir(dir, { withFileTypes: true }),
    catch: () => new FsAccessError({ root, path, reason: "unreadable" }),
  }).pipe(
    Effect.map((dirents) =>
      dirents
        .filter((dirent) => dirent.name !== ".git")
        .map((dirent) => ({ name: dirent.name, path: childPath(path, dirent.name), kind: kindOf(dirent) })),
    ),
  )

const chatFolderParts = (root: string) => {
  const cut = Math.max(root.lastIndexOf("/"), root.lastIndexOf("\\"))
  const parts = { chatsRoot: root.slice(0, cut), threadId: root.slice(cut + 1) }
  return cut > 0 && chatFolder(parts.chatsRoot, parts.threadId) === root ? parts : { chatsRoot: null, threadId: null }
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const git = yield* Git
  const events = yield* Events
  const requireFolder = yield* makeRequireFolder

  const findRoot = SqlSchema.findAll({
    Request: Schema.String,
    Result: Schema.Struct({ baseRef: Schema.NullOr(Schema.String) }),
    execute: (root) => {
      const { chatsRoot, threadId } = chatFolderParts(root)
      return sql`
        SELECT NULL AS base_ref FROM project WHERE root_path = ${root}
        UNION ALL
        SELECT base_ref FROM worktree WHERE path = ${root} AND status != 'removed'
        UNION ALL
        SELECT NULL AS base_ref FROM thread JOIN project ON project.id = thread.project_id
        WHERE project.kind = 'chats' AND project.root_path = ${chatsRoot} AND thread.id = ${threadId}
          AND thread.status != 'archived'
      `
    },
  })

  const knownRoot = (root: string) =>
    Effect.gen(function* () {
      const rows = yield* findRoot(root).pipe(Effect.mapError(persistence("files.root")))
      if (rows.length === 0) return yield* new FsAccessError({ root, path: "", reason: "unknownRoot" })
      yield* requireFolder(root)
      return rows.find((row) => row.baseRef !== null)?.baseRef ?? null
    })

  const prefixes = new Map<string, string>()

  const prefixOf = (root: string) =>
    Effect.gen(function* () {
      const cached = prefixes.get(root)
      if (cached !== undefined) return cached
      const prefix = (yield* git.run(root, ["rev-parse", "--show-prefix"])).trim()
      prefixes.set(root, prefix)
      return prefix
    })

  const committed = (root: string, pathspec: string, baseRef: string | null) =>
    baseRef === null
      ? Effect.succeed([])
      : git
          .run(root, [
            "diff",
            "--name-status",
            "-z",
            "--no-renames",
            "--relative",
            "--merge-base",
            baseRef,
            "--",
            pathspec,
          ])
          .pipe(
            Effect.map(parseNameStatus),
            Effect.orElseSucceed(() => []),
          )

  const gitState = (root: string, path: string, baseRef: string | null) =>
    Effect.gen(function* () {
      const pathspec = path === "" ? "." : path
      const [prefix, porcelain, fromBase] = yield* Effect.all(
        [
          prefixOf(root),
          git.run(root, [
            "status",
            "--porcelain",
            "-z",
            "--no-renames",
            "--untracked-files=normal",
            "--ignored=matching",
            "--",
            pathspec,
          ]),
          committed(root, pathspec, baseRef),
        ],
        { concurrency: "unbounded" },
      )
      const changed = new Map(fromBase.map((file) => [file.path, file.status]))
      const ignored: Array<string> = []
      for (const record of porcelain.split("\0")) {
        const repoPath = record.slice(3)
        if (record.length < 4 || !repoPath.startsWith(prefix)) continue
        const code = record.slice(0, 2)
        const relativePath = repoPath.slice(prefix.length)
        const status = porcelainStatus(code)
        if (code === "!!") ignored.push(relativePath)
        else if (status === "conflict" || !changed.has(relativePath)) changed.set(relativePath, status)
      }
      return { changed, ignored }
    }).pipe(Effect.orElseSucceed(() => ({ changed: new Map<string, ChangedFileStatus>(), ignored: [] })))

  const list = (root: string, path: string) =>
    Effect.gen(function* () {
      const baseRef = yield* knownRoot(root)
      const entries = yield* readEntries(root, path, yield* resolveInside(root, path))
      const { changed, ignored } = yield* gitState(root, path, baseRef)
      return entries
        .map((entry) => ({
          ...entry,
          ignored: isIgnored(entry.path, ignored),
          gitStatus: statusOf(entry.path, changed),
        }))
        .toSorted(byKindThenName)
    })

  const resolve = (root: string, path: string) =>
    Effect.gen(function* () {
      yield* knownRoot(root)
      return yield* resolveInside(root, path)
    })

  const read = (root: string, path: string) =>
    Effect.gen(function* () {
      const file = yield* resolve(root, path)
      return yield* Effect.tryPromise({
        try: () => readStart(file),
        catch: () => new FsAccessError({ root, path, reason: "unreadable" }),
      })
    })

  const preview = (root: string, path: string) =>
    Effect.gen(function* () {
      const file = yield* resolve(root, path)
      const unreadable = () => new FsAccessError({ root, path, reason: "unreadable" })
      const { size } = yield* Effect.tryPromise({ try: () => stat(file), catch: unreadable })
      if (size > MAX_PREVIEW_BYTES) return yield* new FsAccessError({ root, path, reason: "tooLarge" })
      const data = yield* Effect.tryPromise({ try: () => readFile(file), catch: unreadable })
      return { dataUrl: `data:${mimeOf(path)};base64,${data.toString("base64")}` }
    })

  const readChunk = (root: string, path: string, offset: number, length = CHUNK_BYTES) =>
    Effect.gen(function* () {
      const file = yield* resolve(root, path)
      return yield* Effect.tryPromise({
        try: async () => {
          const handle = await open(file, "r")
          try {
            const { size } = await handle.stat()
            const buffer = Buffer.alloc(Math.max(0, Math.min(length, CHUNK_BYTES, size - offset)))
            const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset)
            return { data: buffer.subarray(0, bytesRead).toString("base64"), size }
          } finally {
            await handle.close()
          }
        },
        catch: () => new FsAccessError({ root, path, reason: "unreadable" }),
      })
    })

  const write = (root: string, path: string, content: string, expected: string | null) =>
    Effect.gen(function* () {
      const file = yield* resolve(root, path)
      if (expected !== null) {
        const current = yield* Effect.tryPromise({
          try: () => readFile(file, "utf8"),
          catch: () => new FsAccessError({ root, path, reason: "unreadable" }),
        })
        if (current !== expected) return yield* new FsWriteConflict({ root, path })
      }
      yield* Effect.tryPromise({
        try: () => writeFile(file, content),
        catch: () => new FsAccessError({ root, path, reason: "unwritable" }),
      })
    })

  const resolveEntry = (root: string, path: string) =>
    Effect.gen(function* () {
      const segments = yield* relativeSegments(root, path)
      const name = segments.at(-1)
      if (name === undefined || segments.includes(".git")) {
        return yield* new FsAccessError({ root, path, reason: "outsideRoot" })
      }
      yield* knownRoot(root)
      const parent = yield* resolveInside(root, segments.slice(0, -1).join("/"))
      return join(parent, name)
    })

  const create = (root: string, path: string, kind: "file" | "dir") =>
    Effect.gen(function* () {
      const entry = yield* resolveEntry(root, path)
      yield* mutate(root, path, () => (kind === "dir" ? mkdir(entry) : writeFile(entry, "", { flag: "wx" })))
    })

  const rename = (root: string, from: string, to: string) =>
    Effect.gen(function* () {
      const source = yield* resolveEntry(root, from)
      const target = yield* resolveEntry(root, to)
      const same = yield* Effect.tryPromise({
        try: () => sameEntry(source, target),
        catch: () => new FsAccessError({ root, path: from, reason: "unreadable" }),
      })
      if (same === false) return yield* new FsAccessError({ root, path: to, reason: "exists" })
      yield* mutate(root, from, () => renameFs(source, target))
    })

  const remove = (root: string, path: string) =>
    Effect.gen(function* () {
      const entry = yield* resolveEntry(root, path)
      yield* mutate(root, path, () => rm(entry, { recursive: true }))
    })

  const watchers = new Map<string, Map<string, () => void>>()

  const watchDir = (root: string, path: string, dir: string) =>
    Effect.try(() => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const changed = () => {
        clearTimeout(timer)
        timer = setTimeout(() => Effect.runFork(events.publish({ type: "fs.changed", root, path })), WATCH_DEBOUNCE_MS)
      }
      const watcher = watchFs(dir, changed)
      watcher.on("error", changed)
      return () => {
        clearTimeout(timer)
        watcher.close()
      }
    }).pipe(Effect.option)

  const closeAll = (root: string) => {
    for (const close of watchers.get(root)?.values() ?? []) close()
    watchers.delete(root)
  }

  const watch = (root: string, paths: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      if (paths.length === 0) return closeAll(root)
      yield* knownRoot(root)
      const current = watchers.get(root) ?? new Map<string, () => void>()
      for (const [path, close] of current) {
        if (!paths.includes(path)) {
          close()
          current.delete(path)
        }
      }
      for (const path of new Set(paths)) {
        if (current.has(path)) continue
        const dir = yield* resolveInside(root, path).pipe(
          Effect.map((resolved): string | null => resolved),
          Effect.catchIf(
            (error) => error.reason === "unreadable",
            () => Effect.succeed(null),
          ),
        )
        if (dir === null) continue
        const close = yield* watchDir(root, path, dir)
        if (close._tag === "Some") current.set(path, close.value)
      }
      watchers.set(root, current)
    })

  yield* Effect.addFinalizer(() => Effect.sync(() => [...watchers.keys()].forEach(closeAll)))

  return Files.of({ list, resolve, read, preview, readChunk, write, create, rename, remove, watch })
})

export const layer = Layer.effect(Files, make)
