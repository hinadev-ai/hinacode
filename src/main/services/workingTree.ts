import { spawn } from "node:child_process"
import { lstat, readlink } from "node:fs/promises"
import { join } from "node:path"
import { Effect, FileSystem, Option } from "effect"
import type { Changes } from "../../shared/domain.ts"
import { Git, parseRawWithPatch, RAW_WITH_PATCH_ARGS } from "./Git.ts"

const HASH_CHUNK_SIZE = 200
const GIT_SNAPSHOT_TIMEOUT_MS = 120_000
const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })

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
    const path = (yield* git.run(cwd, [
      "-c",
      "core.fsmonitor=false",
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "index",
    ])).trim()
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
    yield* git.run(cwd, ["-c", "core.fsmonitor=false", "add", "-A"], { env })
    return (yield* git.run(cwd, ["-c", "core.fsmonitor=false", "write-tree"], { env })).trim()
  }).pipe(Effect.scoped)

export const snapshotWorkingTreeNoFilters = (cwd: string) =>
  Effect.gen(function* () {
    const git = yield* Git
    const fs = yield* FileSystem.FileSystem
    const root = yield* readGitRawLine(cwd, ["-c", "core.fsmonitor=false", "rev-parse", "--show-toplevel"])
    const rawPaths = yield* readGitNulRecords(root, [
      "-c",
      "core.fsmonitor=false",
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
    ])
    const uniquePaths = [...new Set(rawPaths)]
    const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "hinacode-proof-index-" })
    const index = join(tmpDir, "index")
    const env = { GIT_INDEX_FILE: index }

    const fileEntries: Array<{ readonly path: string; readonly mode: "100644" | "100755" }> = []
    const symlinkEntries: Array<{ readonly path: string; readonly tmpFile: string }> = []
    const cacheEntries: Array<{ readonly mode: string; readonly oid: string; readonly path: string }> = []

    for (const relPath of uniquePaths) {
      if (relPath.endsWith("/")) {
        return yield* Effect.fail(new Error(`Cannot snapshot nested Git repository at ${relPath}`))
      }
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
        const topLevel = yield* readGitRawLine(fullPath, ["-c", "core.fsmonitor=false", "rev-parse", "--show-toplevel"])
        if (topLevel !== fullPath) {
          return yield* Effect.fail(new Error(`Nested directory at ${relPath} is not a Git repository root`))
        }
        const sha = (yield* git.run(fullPath, ["-c", "core.fsmonitor=false", "rev-parse", "--verify", "HEAD"])).trim()
        cacheEntries.push({ mode: "160000", oid: sha, path: relPath })
      } else {
        return yield* Effect.fail(new Error(`Cannot snapshot unsupported file type at ${relPath}`))
      }
    }

    for (let i = 0; i < fileEntries.length; i += HASH_CHUNK_SIZE) {
      const chunk = fileEntries.slice(i, i + HASH_CHUNK_SIZE)
      const out = yield* git.run(root, [
        "-c",
        "core.fsmonitor=false",
        "hash-object",
        "-w",
        "--no-filters",
        "--",
        ...chunk.map((entry) => entry.path),
      ])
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

    for (let i = 0; i < symlinkEntries.length; i += HASH_CHUNK_SIZE) {
      const chunk = symlinkEntries.slice(i, i + HASH_CHUNK_SIZE)
      const out = yield* git.run(root, [
        "-c",
        "core.fsmonitor=false",
        "hash-object",
        "-w",
        "--no-filters",
        "--",
        ...chunk.map((entry) => entry.tmpFile),
      ])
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

    for (let i = 0; i < cacheEntries.length; i += HASH_CHUNK_SIZE) {
      const chunk = cacheEntries.slice(i, i + HASH_CHUNK_SIZE)
      yield* git.run(
        root,
        [
          "-c",
          "core.fsmonitor=false",
          "update-index",
          "--add",
          ...chunk.flatMap((entry) => ["--cacheinfo", entry.mode, entry.oid, entry.path]),
        ],
        { env },
      )
    }

    return (yield* git.run(root, ["-c", "core.fsmonitor=false", "write-tree"], { env })).trim()
  }).pipe(Effect.scoped)

export const diffTrees = (cwd: string, from: string, to: string) =>
  Effect.gen(function* () {
    const git = yield* Git
    const output = yield* git.run(cwd, [
      "-c",
      "core.fsmonitor=false",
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
    ])
    return parseRawWithPatch(output) satisfies Changes
  })

export const changedPaths = (cwd: string, from: string, to: string) =>
  Effect.gen(function* () {
    const git = yield* Git
    const output = yield* git.run(cwd, [
      "-c",
      "core.fsmonitor=false",
      "diff",
      "--no-renames",
      "--name-only",
      "-z",
      from,
      to,
    ])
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
