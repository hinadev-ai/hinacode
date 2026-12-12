import { basename, join } from "node:path"
import { Effect, FileSystem, Option } from "effect"
import type { ProjectRepository, RepositoryFolder } from "../../shared/domain.ts"
import { parseGitHubRepository } from "../../shared/github.ts"
import { Git } from "./Git.ts"

interface RepositorySettings {
  readonly repositoryFolders: ReadonlyArray<RepositoryFolder>
  readonly ignoredRepositories: ReadonlyArray<string>
}

const LINKED_WORKTREE = /^gitdir:.*[\\/]worktrees[\\/]/m

export const isUsable = (repository: ProjectRepository) => repository.hasCommits && !repository.ignored

export const isRepositoryRoot = (path: string) =>
  Git.use((git) => git.run(path, ["rev-parse", "--show-cdup"])).pipe(
    Effect.map((cdup) => cdup.trim() === ""),
    Effect.orElseSucceed(() => false),
  )

export const isInsideWorkTree = (path: string) =>
  Git.use((git) => git.run(path, ["rev-parse", "--is-inside-work-tree"])).pipe(
    Effect.map((output) => output.trim() === "true"),
    Effect.orElseSucceed(() => false),
  )

const remoteOf = (path: string) =>
  Git.use((git) => git.run(path, ["remote", "get-url", "origin"])).pipe(
    Effect.map((url) => {
      const origin = parseGitHubRepository(url)
      return origin === null ? null : `${origin.owner}/${origin.name}`.toLowerCase()
    }),
    Effect.orElseSucceed(() => null),
  )

const hasCommits = (path: string) =>
  Git.use((git) => git.run(path, ["rev-parse", "--verify", "--quiet", "HEAD"])).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  )

export const describeRepository = (
  { name, path }: RepositoryFolder,
  source: ProjectRepository["source"],
  { ignoredRepositories }: Pick<RepositorySettings, "ignoredRepositories">,
) =>
  Effect.gen(function* () {
    const ignored = ignoredRepositories.includes(name)
    if (source === "added" && !(yield* isRepositoryRoot(path))) {
      return { name, path, source, ignored, hasCommits: false, remote: null, missing: true }
    }
    const found = yield* Effect.all({ hasCommits: hasCommits(path), remote: remoteOf(path) }, { concurrency: 2 })
    return { name, path, source, ignored, ...found, missing: false }
  })

const entryAt = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    if ((yield* fs.stat(path)).type !== "Directory") return "other"
    const dotGit = yield* fs.stat(join(path, ".git")).pipe(Effect.option)
    if (Option.isNone(dotGit)) return "folder"
    if (dotGit.value.type === "Directory") return "repository"
    return LINKED_WORKTREE.test(yield* fs.readFileString(join(path, ".git"))) ? "linkedWorktree" : "repository"
  }).pipe(Effect.orElseSucceed(() => "other" as const))

const discover = (
  rootPath: string,
  folder: string,
  depth: number,
): Effect.Effect<ReadonlyArray<string>, never, Git | FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const names = (yield* fs.readDirectory(join(rootPath, folder))).filter(
      (name) => !name.startsWith(".") && name !== "node_modules",
    )
    const found = yield* Effect.forEach(
      names.map((name) => (folder === "" ? name : `${folder}/${name}`)),
      (name) =>
        entryAt(join(rootPath, name)).pipe(
          Effect.flatMap((entry) => {
            if (entry === "repository") return Effect.succeed([name])
            return entry === "folder" && depth > 0 ? discover(rootPath, name, depth - 1) : Effect.succeed([])
          }),
        ),
      { concurrency: "unbounded" },
    )
    return found.flat()
  }).pipe(Effect.orElseSucceed(() => []))

interface Candidate {
  readonly folder: RepositoryFolder
  readonly source: ProjectRepository["source"]
}

const describeAll = (candidates: ReadonlyArray<Candidate>, settings: RepositorySettings) =>
  Effect.forEach(candidates, ({ folder, source }) => describeRepository(folder, source, settings), {
    concurrency: "unbounded",
  })

export const projectRepositories = (rootPath: string, settings: RepositorySettings) =>
  Effect.gen(function* () {
    const added = settings.repositoryFolders.map((folder): Candidate => ({ folder, source: "added" }))
    if (yield* isRepositoryRoot(rootPath)) {
      if (added.length === 0) return []
      return yield* describeAll(
        [{ folder: { name: basename(rootPath), path: rootPath }, source: "discovered" }, ...added],
        settings,
      )
    }
    if (yield* isInsideWorkTree(rootPath)) return []
    const discovered = (yield* discover(rootPath, "", 1))
      .filter((name) => !settings.repositoryFolders.some((folder) => folder.name === name))
      .map((name): Candidate => ({ folder: { name, path: join(rootPath, name) }, source: "discovered" }))
    return (yield* describeAll([...discovered, ...added], settings)).toSorted((a, b) => a.name.localeCompare(b.name))
  })
