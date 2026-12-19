import { join } from "node:path"
import { Effect, FileSystem, Schema } from "effect"
import { type ProjectAction, RepoConfig } from "../../shared/domain.ts"

export const REPO_CONFIG_FILE = "hinacode.json"

const decodeRepoConfig = Schema.decodeUnknownEffect(RepoConfig)

const nonEmpty = (value: string | undefined) => {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

export const parseRepoConfig = (raw: string) =>
  Effect.try(() => JSON.parse(raw) as unknown).pipe(
    Effect.flatMap(decodeRepoConfig),
    Effect.map((config) => ({
      ...(nonEmpty(config.setupScript) !== null && { setupScript: nonEmpty(config.setupScript)! }),
      ...(nonEmpty(config.settleScript) !== null && { settleScript: nonEmpty(config.settleScript)! }),
      ...(config.actions !== undefined && {
        actions: config.actions.filter((action) => action.name.trim() !== "" && action.command.trim() !== ""),
      }),
    })),
  )

export const readRepoConfig = (fs: FileSystem.FileSystem, dir: string) =>
  Effect.gen(function* () {
    const path = join(dir, REPO_CONFIG_FILE)
    if (!(yield* fs.exists(path).pipe(Effect.orElseSucceed(() => false)))) return null
    const raw = yield* fs.readFileString(path)
    return yield* parseRepoConfig(raw)
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(`ignoring invalid ${REPO_CONFIG_FILE} in ${dir}`, cause).pipe(Effect.as(null)),
    ),
  )

export const readRepoConfigWithFallback = (fs: FileSystem.FileSystem, primaryDir: string, fallbackDir: string) =>
  Effect.gen(function* () {
    const primary = yield* readRepoConfig(fs, primaryDir)
    if (primary !== null || primaryDir === fallbackDir) return primary
    return yield* readRepoConfig(fs, fallbackDir)
  })

export const resolveSetupScript = (
  project: { readonly setupScript: string | null },
  repoConfig: RepoConfig | null,
): string | null => project.setupScript?.trim() || repoConfig?.setupScript?.trim() || null

export const resolveSettleScript = (repoConfig: RepoConfig | null): string | null =>
  repoConfig?.settleScript?.trim() || null

export const mergeRepoActions = (
  local: ReadonlyArray<ProjectAction>,
  repo: ReadonlyArray<ProjectAction> | undefined,
): ReadonlyArray<ProjectAction> => {
  if (repo === undefined || repo.length === 0) return local
  const taken = new Set(local.map((action) => action.name.trim().toLowerCase()))
  return [...local, ...repo.filter((action) => !taken.has(action.name.trim().toLowerCase()))]
}
