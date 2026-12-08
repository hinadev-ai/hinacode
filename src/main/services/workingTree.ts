import { join } from "node:path"
import { Effect, FileSystem, Schema, SchemaTransformation } from "effect"
import type { Changes } from "../../shared/domain.ts"
import { Git, parseRawWithPatch, RAW_WITH_PATCH_ARGS } from "./Git.ts"

export const SingleTree = Schema.TaggedStruct("single", { tree: Schema.String })
export const RepositoryTrees = Schema.TaggedStruct("repositories", {
  trees: Schema.Record(Schema.String, Schema.String),
})

export const TurnTrees = Schema.Union([
  Schema.fromJsonString(RepositoryTrees.fields.trees).pipe(
    Schema.decodeTo(
      RepositoryTrees,
      SchemaTransformation.transform({
        decode: (trees) => RepositoryTrees.make({ trees }),
        encode: ({ trees }) => trees,
      }),
    ),
  ),
  Schema.String.pipe(
    Schema.decodeTo(
      SingleTree,
      SchemaTransformation.transform({ decode: (tree) => SingleTree.make({ tree }), encode: ({ tree }) => tree }),
    ),
  ),
])
export type TurnTrees = typeof TurnTrees.Type

export const joinChanges = (parts: ReadonlyArray<Changes>): Changes => ({
  files: parts.flatMap((part) => part.files),
  patch: parts.map((part) => part.patch).join(""),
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
    if (yield* fs.exists(realIndex)) yield* fs.copyFile(realIndex, index)
    else indexPaths.delete(cwd)
    const env = { GIT_INDEX_FILE: index }
    yield* git.run(cwd, ["add", "-A"], { env })
    return (yield* git.run(cwd, ["write-tree"], { env })).trim()
  }).pipe(Effect.scoped)

export const diffTrees = (cwd: string, from: string, to: string, prefix = "") =>
  Effect.gen(function* () {
    const git = yield* Git
    const output = yield* git.run(cwd, [
      "-c",
      "core.quotePath=false",
      "diff",
      "--no-renames",
      "--no-color",
      "--no-ext-diff",
      `--src-prefix=a/${prefix}`,
      `--dst-prefix=b/${prefix}`,
      ...RAW_WITH_PATCH_ARGS,
      from,
      to,
    ])
    const { files, patch } = parseRawWithPatch(output)
    return { files: files.map((file) => ({ ...file, path: `${prefix}${file.path}` })), patch } satisfies Changes
  })

export const changedPaths = (cwd: string, from: string, to: string) =>
  Effect.gen(function* () {
    const git = yield* Git
    const output = yield* git.run(cwd, ["diff", "--no-renames", "--name-only", "-z", from, to])
    return output.split("\0").filter((path) => path !== "")
  })

export const diffWorkingTree = <E, R>(cwd: string, base: Effect.Effect<string, E, R>, prefix = "") =>
  Effect.gen(function* () {
    const [baseTree, tree] = yield* Effect.all([base, snapshotWorkingTree(cwd)], { concurrency: "unbounded" })
    return yield* diffTrees(cwd, baseTree, tree, prefix)
  })
