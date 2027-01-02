import { type Dirent, existsSync, watch as watchFs } from "node:fs"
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
import { dirname, isAbsolute, join, resolve as resolvePath } from "node:path"
import { Clock, Context, Deferred, Effect, Layer, Schema } from "effect"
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
const GIT_CACHE_TTL_MS = 1_000
const MAX_GIT_CACHE_ROOTS = 32

const IGNORED_WATCH_NAMES: ReadonlySet<string> = new Set([".DS_Store", "Thumbs.db", "4913"])
const IGNORED_WATCH_SUFFIXES: ReadonlyArray<string> = [".swp", ".swo", ".swx", ".swn", "~", ".part", ".crdownload"]

const watchSegments = (filename: string | Buffer | null | undefined): ReadonlyArray<string> => {
  if (filename == null) return []
  const text = typeof filename === "string" ? filename : filename.toString("utf8")
  return text.replaceAll("\\", "/").split("/").filter(Boolean)
}

export const isGitWatchFilename = (filename: string | Buffer | null | undefined): boolean =>
  watchSegments(filename).includes(".git")

export const isIgnoredWatchFilename = (filename: string | Buffer | null | undefined, eventType?: string): boolean => {
  const segments = watchSegments(filename)
  if (segments.length === 0) return false
  if (segments.includes(".git")) return true
  if (segments.includes("node_modules")) {
    return segments.length > 1 || eventType !== "rename"
  }
  const name = segments.at(-1) ?? ""
  if (IGNORED_WATCH_NAMES.has(name)) return true
  if (name.startsWith(".#") || name.startsWith(".~lock.") || name.startsWith("~$")) return true
  if (name.length >= 2 && name.startsWith("#") && name.endsWith("#")) return true
  return IGNORED_WATCH_SUFFIXES.some((suffix) => name.endsWith(suffix))
}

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

const normalizeStatus = (status: ChangedFileStatus): ChangedFileStatus => (status === "deleted" ? "modified" : status)

const combineStatus = (current: ChangedFileStatus | undefined, next: ChangedFileStatus): ChangedFileStatus => {
  const normalized = normalizeStatus(next)
  if (current === undefined) return normalized
  if (current === "conflict" || normalized === "conflict") return "conflict"
  return current === normalized ? current : "modified"
}

const addStatus = (map: Map<string, ChangedFileStatus>, key: string, status: ChangedFileStatus) => {
  map.set(key, combineStatus(map.get(key), status))
}

export interface GitIndex {
  readonly statusByPath: ReadonlyMap<string, ChangedFileStatus>
  readonly dirPrefixStatus: ReadonlyMap<string, ChangedFileStatus>
  readonly ignoredExact: ReadonlySet<string>
  readonly ignoredDirs: ReadonlySet<string>
}

const EMPTY_GIT_INDEX: GitIndex = {
  statusByPath: new Map(),
  dirPrefixStatus: new Map(),
  ignoredExact: new Set(),
  ignoredDirs: new Set(),
}

export const buildGitIndex = (
  changed: ReadonlyMap<string, ChangedFileStatus>,
  ignored: ReadonlyArray<string>,
): GitIndex => {
  const statusByPath = new Map<string, ChangedFileStatus>()
  const dirPrefixStatus = new Map<string, ChangedFileStatus>()
  for (const [rawPath, status] of changed) {
    const isDir = rawPath.endsWith("/")
    const path = isDir ? rawPath.slice(0, -1) : rawPath
    if (path === "") continue
    addStatus(statusByPath, path, status)
    if (isDir) addStatus(dirPrefixStatus, path, status)
    for (let slash = path.lastIndexOf("/"); slash !== -1; slash = path.lastIndexOf("/", slash - 1)) {
      addStatus(statusByPath, path.slice(0, slash), status)
    }
  }
  const ignoredExact = new Set<string>()
  const ignoredDirs = new Set<string>()
  for (const ignoredPath of ignored) {
    if (ignoredPath.endsWith("/")) {
      const dir = ignoredPath.slice(0, -1)
      if (dir !== "") ignoredDirs.add(dir)
    } else if (ignoredPath !== "") {
      ignoredExact.add(ignoredPath)
    }
  }
  return { statusByPath, dirPrefixStatus, ignoredExact, ignoredDirs }
}

export const statusOfPath = (path: string, index: GitIndex): ChangedFileStatus | null => {
  let result = index.statusByPath.get(path)
  if (index.dirPrefixStatus.size > 0) {
    for (let slash = path.indexOf("/"); slash !== -1; slash = path.indexOf("/", slash + 1)) {
      const prefixStatus = index.dirPrefixStatus.get(path.slice(0, slash))
      if (prefixStatus !== undefined) result = combineStatus(result, prefixStatus)
    }
  }
  return result ?? null
}

export const isPathIgnored = (path: string, index: GitIndex): boolean => {
  if (index.ignoredExact.has(path) || index.ignoredDirs.has(path)) return true
  if (index.ignoredDirs.size === 0) return false
  for (let slash = path.indexOf("/"); slash !== -1; slash = path.indexOf("/", slash + 1)) {
    if (index.ignoredDirs.has(path.slice(0, slash))) return true
  }
  return false
}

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
  const scope = yield* Effect.scope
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

  interface CachedGit {
    readonly baseRef: string | null
    readonly index: GitIndex
    readonly cachedAt: number
    readonly expiresAt: number
  }

  interface ActiveGitScan {
    readonly baseRef: string | null
    readonly generation: number
    readonly deferred: Deferred.Deferred<GitIndex>
  }

  interface QueuedGitScan {
    baseRef: string | null
    readonly deferred: Deferred.Deferred<GitIndex>
  }

  interface GitRootState {
    generation: number
    cached: CachedGit | null
    running: ActiveGitScan | null
    next: QueuedGitScan | null
  }

  const prefixes = new Map<string, string>()
  const gitStates = new Map<string, GitRootState>()

  const getGitRootState = (root: string): GitRootState => {
    let state = gitStates.get(root)
    if (state === undefined) {
      state = { generation: 0, cached: null, running: null, next: null }
      gitStates.set(root, state)
    }
    return state
  }

  const pruneGitStates = (now: number) => {
    for (const [root, state] of gitStates) {
      if (state.running !== null || state.next !== null) continue
      if (state.cached === null || now < state.cached.cachedAt || now >= state.cached.expiresAt) {
        gitStates.delete(root)
      }
    }
    if (gitStates.size <= MAX_GIT_CACHE_ROOTS) return
    for (const [root, state] of gitStates) {
      if (gitStates.size <= MAX_GIT_CACHE_ROOTS) break
      if (state.running === null && state.next === null) gitStates.delete(root)
    }
  }

  const invalidateGit = (root: string) => {
    const state = gitStates.get(root)
    if (state === undefined) return
    state.generation += 1
    state.cached = null
    if (state.running === null && state.next === null) gitStates.delete(root)
  }

  const prefixOf = (root: string) =>
    Effect.gen(function* () {
      const cached = prefixes.get(root)
      if (cached !== undefined) return cached
      const prefix = (yield* git.run(root, ["rev-parse", "--show-prefix"])).trim()
      prefixes.set(root, prefix)
      return prefix
    })

  const committed = (root: string, baseRef: string | null) =>
    baseRef === null
      ? Effect.succeed([])
      : git
          .run(root, ["diff", "--name-status", "-z", "--no-renames", "--relative", "--merge-base", baseRef, "--", "."])
          .pipe(
            Effect.map(parseNameStatus),
            Effect.orElseSucceed(() => []),
          )

  const computeGitState = (root: string, baseRef: string | null) =>
    Effect.gen(function* () {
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
            ".",
          ]),
          committed(root, baseRef),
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
      return buildGitIndex(changed, ignored)
    }).pipe(Effect.orElseSucceed(() => EMPTY_GIT_INDEX))

  const launchGitScan = (
    root: string,
    state: GitRootState,
    baseRef: string | null,
    deferred: Deferred.Deferred<GitIndex>,
  ): Effect.Effect<void> =>
    Effect.gen(function* () {
      const generation = state.generation
      const active: ActiveGitScan = { baseRef, generation, deferred }
      state.running = active
      yield* computeGitState(root, baseRef).pipe(
        Effect.onExit((exit) =>
          Effect.gen(function* () {
            const index = exit._tag === "Success" ? exit.value : EMPTY_GIT_INDEX
            const now = yield* Clock.currentTimeMillis
            if (state.running === active) state.running = null
            if (exit._tag === "Success" && state.generation === generation) {
              state.cached = { baseRef, index, cachedAt: now, expiresAt: now + GIT_CACHE_TTL_MS }
            }
            yield* Deferred.succeed(deferred, index)
            const queued = state.next
            if (queued !== null) {
              state.next = null
              yield* launchGitScan(root, state, queued.baseRef, queued.deferred)
            } else if (state.cached === null) {
              if (gitStates.get(root) === state) gitStates.delete(root)
            } else {
              pruneGitStates(now)
            }
          }),
        ),
        Effect.forkIn(scope),
      )
    })

  const gitState = (root: string, baseRef: string | null) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const state = getGitRootState(root)
      const cached = state.cached
      if (cached !== null && cached.baseRef === baseRef && now >= cached.cachedAt && now < cached.expiresAt) {
        return cached.index
      }
      if (state.running !== null) {
        if (state.running.generation === state.generation && state.running.baseRef === baseRef) {
          return yield* Deferred.await(state.running.deferred)
        }
        if (state.next === null) {
          state.next = { baseRef, deferred: yield* Deferred.make<GitIndex>() }
        } else {
          state.next.baseRef = baseRef
        }
        return yield* Deferred.await(state.next.deferred)
      }
      const deferred = yield* Deferred.make<GitIndex>()
      yield* launchGitScan(root, state, baseRef, deferred)
      return yield* Deferred.await(deferred)
    })

  const list = (root: string, path: string) =>
    Effect.gen(function* () {
      const baseRef = yield* knownRoot(root)
      const entries = yield* readEntries(root, path, yield* resolveInside(root, path))
      const index = yield* gitState(root, baseRef)
      return entries
        .map((entry) => ({
          ...entry,
          ignored: isPathIgnored(entry.path, index),
          gitStatus: statusOfPath(entry.path, index),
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
      invalidateGit(root)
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
      invalidateGit(root)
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
      invalidateGit(root)
    })

  const remove = (root: string, path: string) =>
    Effect.gen(function* () {
      const entry = yield* resolveEntry(root, path)
      yield* mutate(root, path, () => rm(entry, { recursive: true }))
      invalidateGit(root)
    })

  const watchers = new Map<string, Map<string, () => void>>()
  const gitDirWatchers = new Map<string, () => void>()
  const watchEpoch = new Map<string, number>()
  let nextWatchEpoch = 0
  let disposed = false

  const watchGitDirs = (root: string, dirs: ReadonlyArray<string>) =>
    Effect.sync(() => {
      const invalidate = () => invalidateGit(root)
      const closers: Array<() => void> = []
      for (const dir of dirs) {
        try {
          const watcher = watchFs(dir, invalidate)
          watcher.on("error", invalidate)
          closers.push(() => watcher.close())
        } catch {}
      }
      return closers.length === 0
        ? null
        : () => {
            for (const close of closers) close()
          }
    })

  const resolveGitDirs = (root: string, baseRef: string | null) =>
    Effect.gen(function* () {
      const dirs = new Set<string>()
      const rawDirs = yield* git
        .run(root, ["rev-parse", "--git-dir", "--git-common-dir"])
        .pipe(Effect.orElseSucceed(() => ""))
      const resolvedDirs = rawDirs
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => resolvePath(root, line))
      for (const dir of resolvedDirs) {
        dirs.add(dir)
        dirs.add(join(dir, "refs", "heads"))
      }
      const commonDir = resolvedDirs[1] ?? resolvedDirs[0]
      if (commonDir !== undefined && baseRef !== null) {
        const symbolic = yield* git
          .run(root, ["rev-parse", "--symbolic-full-name", baseRef])
          .pipe(Effect.orElseSucceed(() => ""))
        const fullRef = symbolic.trim()
        if (fullRef.startsWith("refs/")) {
          let refDir = dirname(join(commonDir, fullRef))
          // oxlint-disable-next-line hinacode/no-sync-fs-in-service -- walks up at most a few parent dirs inside .git/refs once per watcher setup
          while (refDir !== commonDir && refDir.startsWith(commonDir) && !existsSync(refDir)) {
            const parent = dirname(refDir)
            if (parent === refDir) break
            refDir = parent
          }
          dirs.add(refDir)
        }
      }
      return [...dirs]
    })

  const watchDir = (root: string, path: string, dir: string) =>
    Effect.try(() => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const schedule = () => {
        invalidateGit(root)
        clearTimeout(timer)
        timer = setTimeout(() => Effect.runFork(events.publish({ type: "fs.changed", root, path })), WATCH_DEBOUNCE_MS)
      }
      const watcher = watchFs(dir, (eventType, filename) => {
        if (isGitWatchFilename(filename)) return invalidateGit(root)
        if (isIgnoredWatchFilename(filename, eventType)) return
        schedule()
      })
      watcher.on("error", schedule)
      return () => {
        clearTimeout(timer)
        watcher.close()
      }
    }).pipe(Effect.option)

  const closeAll = (root: string) => {
    for (const close of watchers.get(root)?.values() ?? []) close()
    watchers.delete(root)
    gitDirWatchers.get(root)?.()
    gitDirWatchers.delete(root)
    watchEpoch.delete(root)
    invalidateGit(root)
  }

  const watch = (root: string, paths: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      if (paths.length === 0) return closeAll(root)
      const epoch = ++nextWatchEpoch
      watchEpoch.set(root, epoch)
      const isStale = () => disposed || watchEpoch.get(root) !== epoch
      const baseRef = yield* knownRoot(root).pipe(
        Effect.tapError(() =>
          Effect.sync(() => {
            if (watchEpoch.get(root) === epoch && !watchers.has(root)) watchEpoch.delete(root)
          }),
        ),
      )
      if (isStale()) return
      const wanted = new Set(paths)
      const existing = watchers.get(root)
      if (existing !== undefined) {
        for (const [path, close] of existing) {
          if (!wanted.has(path)) {
            close()
            existing.delete(path)
          }
        }
        if (existing.size === 0) watchers.delete(root)
      }
      for (const path of wanted) {
        if (isStale()) return
        if (watchers.get(root)?.has(path)) continue
        const dir = yield* resolveInside(root, path).pipe(
          Effect.map((resolved): string | null => resolved),
          Effect.catchIf(
            (error) => error.reason === "unreadable",
            () => Effect.succeed(null),
          ),
        )
        if (isStale()) return
        if (dir === null) continue
        const close = yield* watchDir(root, path, dir)
        if (close._tag !== "Some") continue
        if (isStale()) {
          close.value()
          return
        }
        let current = watchers.get(root)
        if (current === undefined) {
          current = new Map()
          watchers.set(root, current)
        }
        current.set(path, close.value)
      }
      if (!isStale() && !gitDirWatchers.has(root)) {
        const gitDirs = yield* resolveGitDirs(root, baseRef)
        if (!isStale() && gitDirs.length > 0 && !gitDirWatchers.has(root)) {
          const close = yield* watchGitDirs(root, gitDirs)
          if (close !== null) {
            if (isStale()) close()
            else gitDirWatchers.set(root, close)
          }
        }
      }
    })

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      disposed = true
      ;[...new Set([...watchers.keys(), ...gitDirWatchers.keys()])].forEach(closeAll)
      watchEpoch.clear()
      gitStates.clear()
    }),
  )

  return Files.of({ list, resolve, read, preview, readChunk, write, create, rename, remove, watch })
})

export const layer = Layer.effect(Files, make)
