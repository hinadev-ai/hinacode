import { spawn } from "node:child_process"
import { lstat, readlink, realpath } from "node:fs/promises"
import { delimiter, join, resolve } from "node:path"
import { Effect, FileSystem, Option } from "effect"
import type { Changes } from "../../shared/domain.ts"
import { Git, parseRawWithPatch, RAW_WITH_PATCH_ARGS } from "./Git.ts"

const HASH_CHUNK_SIZE = 100
const MAX_ARG_CHARS = 8000
const GIT_SNAPSHOT_TIMEOUT_MS = 120_000
const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
const PIPELINE_GIT_FLAGS = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"] as const

const normalizeComparablePath = (value: string) => {
  const normalized = resolve(value)
  return process.platform === "win32" ? normalized.toLowerCase() : normalized
}

const samePath = (left: string, right: string) =>
  Effect.gen(function* () {
    const [realLeft, realRight] = yield* Effect.all([
      Effect.tryPromise(() => realpath(left)).pipe(Effect.orElseSucceed(() => left)),
      Effect.tryPromise(() => realpath(right)).pipe(Effect.orElseSucceed(() => right)),
    ])
    return normalizeComparablePath(realLeft) === normalizeComparablePath(realRight)
  })

const chunkByArgBudget = <T>(items: ReadonlyArray<T>, pathOf: (item: T) => string): Array<ReadonlyArray<T>> => {
  const chunks: Array<Array<T>> = []
  let current: Array<T> = []
  let chars = 0
  for (const item of items) {
    const len = pathOf(item).length + 1
    if (current.length > 0 && (current.length >= HASH_CHUNK_SIZE || chars + len > MAX_ARG_CHARS)) {
      chunks.push(current)
      current = []
      chars = 0
    }
    current.push(item)
    chars += len
  }
  if (current.length > 0) chunks.push(current)
  return chunks
}

const runGitWithStdin = (
  cwd: string,
  args: ReadonlyArray<string>,
  input: Buffer,
  env?: Readonly<Record<string, string>>,
) =>
  Effect.callback<void, Error>((resume) => {
    let settled = false
    const stderrChunks: Array<Buffer> = []
    const child = spawn("git", args, {
      cwd,
      env: env === undefined ? process.env : { ...process.env, ...env },
      stdio: ["pipe", "ignore", "pipe"],
    })

    const settle = (effect: Effect.Effect<void, Error>) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resume(effect)
    }

    const stopChild = () => {
      if (!child.killed && child.exitCode === null) {
        child.kill("SIGTERM")
      }
    }

    const timer = setTimeout(() => {
      stopChild()
      settle(Effect.fail(new Error(`git ${args.join(" ")} timed out after ${GIT_SNAPSHOT_TIMEOUT_MS}ms`)))
    }, GIT_SNAPSHOT_TIMEOUT_MS)

    child.stderr.on("data", (chunk: Buffer) => {
      if (stderrChunks.length < 16) stderrChunks.push(chunk)
    })

    child.stdin.on("error", (error) => {
      settle(Effect.fail(error))
    })

    child.on("error", (error) => {
      settle(Effect.fail(error))
    })

    child.on("close", (code, signal) => {
      if (settled) return
      if (code !== 0) {
        const stderr = Buffer.concat(stderrChunks).toString("utf8").trim()
        settle(
          Effect.fail(
            new Error(
              stderr || `git ${args.join(" ")} failed with ${code !== null ? `code ${code}` : `signal ${signal}`}`,
            ),
          ),
        )
        return
      }
      settle(Effect.void)
    })

    child.stdin.end(input)

    return Effect.sync(() => {
      settled = true
      clearTimeout(timer)
      stopChild()
    })
  })

const formatAlternatePath = (value: string) =>
  value.includes(delimiter) || value.includes('"')
    ? `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`
    : value

export const pipelineGitObjectEnv = (cwd: string, objectDir?: string | undefined) =>
  Effect.gen(function* () {
    if (objectDir === undefined) return {} as Record<string, string>
    const git = yield* Git
    const fs = yield* FileSystem.FileSystem
    const repoObjects = (yield* git.run(cwd, [
      ...PIPELINE_GIT_FLAGS,
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "objects",
    ])).trim()
    yield* fs.makeDirectory(objectDir, { recursive: true })
    const existing = process.env["GIT_ALTERNATE_OBJECT_DIRECTORIES"]
    const alternate =
      existing !== undefined && existing !== ""
        ? `${formatAlternatePath(repoObjects)}${delimiter}${existing}`
        : formatAlternatePath(repoObjects)
    return {
      GIT_OBJECT_DIRECTORY: objectDir,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: alternate,
    } as Record<string, string>
  })

const stripGitNewline = (value: string) =>
  process.platform === "win32" ? value.replace(/\r?\n$/, "") : value.endsWith("\n") ? value.slice(0, -1) : value

const runGitRawStream = <A>(
  cwd: string,
  args: ReadonlyArray<string>,
  handlers: {
    readonly onChunk: (chunk: Buffer) => void
    readonly finish: () => A
  },
) =>
  Effect.callback<A, Error>((resume) => {
    let settled = false
    const stderrChunks: Array<Buffer> = []
    const child = spawn("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"] })

    const settle = (effect: Effect.Effect<A, Error>) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resume(effect)
    }

    const stopChild = () => {
      if (!child.killed && child.exitCode === null) {
        child.kill("SIGTERM")
      }
    }

    const timer = setTimeout(() => {
      stopChild()
      settle(Effect.fail(new Error(`git ${args.join(" ")} timed out after ${GIT_SNAPSHOT_TIMEOUT_MS}ms`)))
    }, GIT_SNAPSHOT_TIMEOUT_MS)

    child.stdout.on("data", (chunk: Buffer) => {
      if (settled) return
      try {
        handlers.onChunk(chunk)
      } catch (error) {
        stopChild()
        settle(Effect.fail(error instanceof Error ? error : new Error(String(error))))
      }
    })

    child.stderr.on("data", (chunk: Buffer) => {
      if (stderrChunks.length < 16) stderrChunks.push(chunk)
    })

    child.on("error", (error) => {
      settle(Effect.fail(error))
    })

    child.on("close", (code, signal) => {
      if (settled) return
      if (code !== 0) {
        const stderr = Buffer.concat(stderrChunks).toString("utf8").trim()
        settle(
          Effect.fail(
            new Error(
              stderr || `git ${args.join(" ")} failed with ${code !== null ? `code ${code}` : `signal ${signal}`}`,
            ),
          ),
        )
        return
      }
      try {
        settle(Effect.succeed(handlers.finish()))
      } catch (error) {
        settle(Effect.fail(error instanceof Error ? error : new Error(String(error))))
      }
    })

    return Effect.sync(() => {
      settled = true
      clearTimeout(timer)
      stopChild()
    })
  })

const readGitRawLine = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.suspend(() => {
    const chunks: Array<Buffer> = []
    return runGitRawStream(cwd, args, {
      onChunk: (chunk) => {
        chunks.push(chunk)
      },
      finish: () => stripGitNewline(STRICT_UTF8.decode(Buffer.concat(chunks))),
    })
  })

const readGitNulRecords = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.suspend(() => {
    const records: Array<string> = []
    let pending: Array<Buffer> = []
    return runGitRawStream(cwd, args, {
      onChunk: (chunk) => {
        let start = 0
        for (let i = 0; i < chunk.length; i += 1) {
          if (chunk[i] === 0) {
            const part = chunk.subarray(start, i)
            const full = pending.length === 0 ? part : Buffer.concat([...pending, part])
            pending = []
            if (full.length > 0) records.push(STRICT_UTF8.decode(full))
            start = i + 1
          }
        }
        if (start < chunk.length) pending.push(chunk.subarray(start))
      },
      finish: () => {
        if (pending.length > 0) {
          const full = Buffer.concat(pending)
          pending = []
          if (full.length > 0) records.push(STRICT_UTF8.decode(full))
        }
        return records
      },
    })
  })

const indexPaths = new Map<string, string>()

const indexPathOf = (cwd: string) =>
  Effect.gen(function* () {
    const cached = indexPaths.get(cwd)
    if (cached !== undefined) return cached
    const git = yield* Git
    const path = (yield* git.run(cwd, ["rev-parse", "--path-format=absolute", "--git-path", "index"])).trim()
    indexPaths.set(cwd, path)
    return path
  })

export const snapshotWorkingTree = (cwd: string) =>
  Effect.gen(function* () {
    const git = yield* Git
    const fs = yield* FileSystem.FileSystem
    const realIndex = yield* indexPathOf(cwd)
    const index = join(yield* fs.makeTempDirectoryScoped({ prefix: "hinacode-index-" }), "index")
    // FIXME: `git add -A` rehashes every file unless the index copy keeps the real index's stat cache
    if (yield* fs.exists(realIndex)) {
      const { mtime } = yield* fs.stat(realIndex)
      yield* fs.copyFile(realIndex, index)
      if (Option.isSome(mtime)) {
        // FIXME: git misses a same-size edit made in the second it was staged if the index looks newer; 1 ms undoes Date rounding
        const copiedAt = new Date(mtime.value.getTime() - 1)
        yield* fs.utimes(index, copiedAt, copiedAt)
      }
    } else indexPaths.delete(cwd)
    const env = { GIT_INDEX_FILE: index }
    yield* git.run(cwd, ["-c", "core.hooksPath=/dev/null", "add", "-A"], { env })
    return (yield* git.run(cwd, ["-c", "core.hooksPath=/dev/null", "write-tree"], { env })).trim()
  }).pipe(Effect.scoped)

export interface PipelineSnapshotResult {
  readonly tree: string
  readonly dirtySubmodules: ReadonlyArray<string>
}

export const snapshotWorkingTreeNoFilters = (cwd: string, options?: { readonly objectDir?: string | undefined }) =>
  Effect.gen(function* () {
    const git = yield* Git
    const fs = yield* FileSystem.FileSystem
    const root = yield* readGitRawLine(cwd, [...PIPELINE_GIT_FLAGS, "rev-parse", "--show-toplevel"])
    const rawPaths = yield* readGitNulRecords(root, [
      ...PIPELINE_GIT_FLAGS,
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
    ])
    const uniquePaths = [...new Set(rawPaths)]
    const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "hinacode-proof-index-" })
    const index = join(tmpDir, "index")
    const objectEnv = yield* pipelineGitObjectEnv(root, options?.objectDir)
    const env = { ...objectEnv, GIT_INDEX_FILE: index }

    const fileEntries: Array<{ readonly path: string; readonly mode: "100644" | "100755" }> = []
    const symlinkEntries: Array<{ readonly path: string; readonly tmpFile: string }> = []
    const cacheEntries: Array<{ readonly mode: string; readonly oid: string; readonly path: string }> = []
    const dirtySubmodules: Array<string> = []
    const symlinkAncestorCache = new Map<string, boolean>()

    const isSymlinkSegment = (segmentPath: string) =>
      Effect.gen(function* () {
        const cached = symlinkAncestorCache.get(segmentPath)
        if (cached !== undefined) return cached
        const isLink = yield* Effect.tryPromise({
          try: () => lstat(join(root, segmentPath)),
          catch: (error) => error,
        }).pipe(
          Effect.map((info) => info.isSymbolicLink()),
          Effect.catch((error) =>
            typeof error === "object" &&
            error !== null &&
            "code" in error &&
            (error.code === "ENOENT" || error.code === "ENOTDIR")
              ? Effect.succeed(false)
              : Effect.fail(error),
          ),
        )
        symlinkAncestorCache.set(segmentPath, isLink)
        return isLink
      })

    const hasSymlinkParent = (relPath: string) =>
      Effect.gen(function* () {
        let slash = relPath.indexOf("/")
        while (slash !== -1) {
          const ancestor = relPath.slice(0, slash)
          if (yield* isSymlinkSegment(ancestor)) return true
          slash = relPath.indexOf("/", slash + 1)
        }
        return false
      })

    for (const relPath of uniquePaths) {
      if (relPath.endsWith("/")) {
        return yield* Effect.fail(new Error(`Cannot snapshot nested Git repository at ${relPath}`))
      }
      if (yield* hasSymlinkParent(relPath)) continue
      const fullPath = join(root, relPath)
      const stat = yield* Effect.tryPromise({
        try: () => lstat(fullPath),
        catch: (error) => error,
      }).pipe(
        Effect.catch((error) =>
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          (error.code === "ENOENT" || error.code === "ENOTDIR")
            ? Effect.succeed(null)
            : Effect.fail(error),
        ),
      )
      if (stat === null) continue
      if (stat.isSymbolicLink()) {
        symlinkAncestorCache.set(relPath, true)
        const target = yield* Effect.tryPromise(() => readlink(fullPath))
        const tmpFile = join(tmpDir, `symlink-${symlinkEntries.length}`)
        yield* fs.writeFileString(tmpFile, target)
        symlinkEntries.push({ path: relPath, tmpFile })
      } else if (stat.isFile()) {
        fileEntries.push({ path: relPath, mode: (stat.mode & 0o111) !== 0 ? "100755" : "100644" })
      } else if (stat.isDirectory()) {
        const hasDotGit = yield* Effect.tryPromise({
          try: () => lstat(join(fullPath, ".git")),
          catch: (error) => error,
        }).pipe(
          Effect.map(() => true),
          Effect.catch((error) =>
            typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT"
              ? Effect.succeed(false)
              : Effect.fail(error),
          ),
        )
        if (!hasDotGit) continue
        const topLevel = yield* readGitRawLine(fullPath, [...PIPELINE_GIT_FLAGS, "rev-parse", "--show-toplevel"])
        if (!(yield* samePath(topLevel, fullPath))) {
          return yield* Effect.fail(new Error(`Nested directory at ${relPath} is not a Git repository root`))
        }
        const sha = (yield* git.run(fullPath, [...PIPELINE_GIT_FLAGS, "rev-parse", "--verify", "HEAD"])).trim()
        const subStatus = (yield* git.run(fullPath, [
          ...PIPELINE_GIT_FLAGS,
          "status",
          "--porcelain",
          "--untracked-files=normal",
        ])).trim()
        if (subStatus !== "") dirtySubmodules.push(relPath)
        cacheEntries.push({ mode: "160000", oid: sha, path: relPath })
      } else {
        return yield* Effect.fail(new Error(`Cannot snapshot unsupported file type at ${relPath}`))
      }
    }

    for (const chunk of chunkByArgBudget(fileEntries, (entry) => entry.path)) {
      const out = yield* git.run(
        root,
        [...PIPELINE_GIT_FLAGS, "hash-object", "-w", "--no-filters", "--", ...chunk.map((entry) => entry.path)],
        { env: objectEnv },
      )
      const oids = out
        .trim()
        .split("\n")
        .filter((line) => line !== "")
      if (oids.length !== chunk.length) {
        return yield* Effect.fail(new Error("Unexpected hash-object output count during workspace snapshot"))
      }
      for (let j = 0; j < chunk.length; j += 1) {
        const entry = chunk[j]
        const oid = oids[j]
        if (entry !== undefined && oid !== undefined) {
          cacheEntries.push({ mode: entry.mode, oid, path: entry.path })
        }
      }
    }

    for (const chunk of chunkByArgBudget(symlinkEntries, (entry) => entry.tmpFile)) {
      const out = yield* git.run(
        root,
        [...PIPELINE_GIT_FLAGS, "hash-object", "-w", "--no-filters", "--", ...chunk.map((entry) => entry.tmpFile)],
        { env: objectEnv },
      )
      const oids = out
        .trim()
        .split("\n")
        .filter((line) => line !== "")
      if (oids.length !== chunk.length) {
        return yield* Effect.fail(new Error("Unexpected symlink hash-object output count during workspace snapshot"))
      }
      for (let j = 0; j < chunk.length; j += 1) {
        const entry = chunk[j]
        const oid = oids[j]
        if (entry !== undefined && oid !== undefined) {
          cacheEntries.push({ mode: "120000", oid, path: entry.path })
        }
      }
    }

    if (cacheEntries.length > 0) {
      const indexInfo = Buffer.from(
        cacheEntries.map((entry) => `${entry.mode} ${entry.oid}\t${entry.path}\0`).join(""),
        "utf8",
      )
      yield* runGitWithStdin(root, [...PIPELINE_GIT_FLAGS, "update-index", "-z", "--index-info"], indexInfo, env)
    }

    const tree = (yield* git.run(root, [...PIPELINE_GIT_FLAGS, "write-tree"], { env })).trim()
    return { tree, dirtySubmodules } satisfies PipelineSnapshotResult
  }).pipe(Effect.scoped)

export const diffTrees = (cwd: string, from: string, to: string) =>
  Effect.gen(function* () {
    const git = yield* Git
    const output = yield* git.run(cwd, [
      "-c",
      "core.quotePath=false",
      "diff",
      "--no-renames",
      "--no-color",
      "--no-ext-diff",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      ...RAW_WITH_PATCH_ARGS,
      from,
      to,
    ])
    return parseRawWithPatch(output) satisfies Changes
  })

export const diffTreesNoFilters = (
  cwd: string,
  from: string,
  to: string,
  options?: { readonly objectDir?: string | undefined },
) =>
  Effect.gen(function* () {
    const git = yield* Git
    const env = options?.objectDir === undefined ? undefined : yield* pipelineGitObjectEnv(cwd, options.objectDir)
    const output = yield* git.run(
      cwd,
      [
        ...PIPELINE_GIT_FLAGS,
        "-c",
        "core.quotePath=false",
        "diff",
        "--no-renames",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        ...RAW_WITH_PATCH_ARGS,
        from,
        to,
      ],
      env === undefined ? undefined : { env },
    )
    return parseRawWithPatch(output) satisfies Changes
  })

export const changedPaths = (cwd: string, from: string, to: string) =>
  Effect.gen(function* () {
    const git = yield* Git
    const output = yield* git.run(cwd, ["diff", "--no-renames", "--name-only", "-z", from, to])
    return output.split("\0").filter((path) => path !== "")
  })

export const diffWorkingTree = <E, R>(cwd: string, base: Effect.Effect<string, E, R>) =>
  Effect.gen(function* () {
    const [baseTree, tree] = yield* Effect.all([base, snapshotWorkingTree(cwd)], { concurrency: "unbounded" })
    return yield* diffTrees(cwd, baseTree, tree)
  })

export const hasTreeObject = (cwd: string, tree: string) =>
  Effect.gen(function* () {
    const git = yield* Git
    const kind = yield* git.run(cwd, ["cat-file", "-t", tree]).pipe(
      Effect.map((output) => output.trim()),
      Effect.orElseSucceed(() => ""),
    )
    return kind === "tree"
  })

export const restoreWorkingTree = (cwd: string, targetTree: string) =>
  Effect.gen(function* () {
    const git = yield* Git
    const fs = yield* FileSystem.FileSystem
    const currentTree = yield* snapshotWorkingTree(cwd)
    const { files } = yield* diffTrees(cwd, targetTree, currentTree)
    if (files.length === 0) return []
    const root = (yield* git.run(cwd, ["rev-parse", "--show-toplevel"])).trim()
    const added = files.filter((file) => file.status === "added")
    yield* Effect.forEach(added, (file) => fs.remove(join(root, file.path), { force: true }), { discard: true })
    const restored = files.filter((file) => file.status !== "added").map((file) => file.path)
    if (restored.length > 0) {
      yield* git.run(root, ["restore", `--source=${targetTree}`, "--worktree", "--", ...restored], {
        env: { GIT_LITERAL_PATHSPECS: "1" },
      })
      const missing = yield* Effect.filter(restored, (path) =>
        fs.exists(join(root, path)).pipe(Effect.map((exists) => !exists)),
      )
      if (missing.length > 0) {
        yield* git.run(root, ["restore", `--source=${targetTree}`, "--worktree", "--", ...missing], {
          env: { GIT_LITERAL_PATHSPECS: "1" },
        })
      }
    }
    return files.map((file) => file.path)
  })
