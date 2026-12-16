import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { Data, Effect, Option, Schema } from "effect"
import { CLAUDE_EFFORT_LEVELS, type ModelInfo } from "../../../shared/agent.ts"
import { claudeProxyEnv } from "../claude/gatewayEnv.ts"

export const DEFAULT_SAKANA_ORIGIN = "https://api.sakana.ai"
const REQUEST_TIMEOUT_MS = 5000

const SakanaApiModel = Schema.Struct({
  id: Schema.String,
  display_name: Schema.optionalKey(Schema.String),
  reasoning_levels: Schema.optionalKey(Schema.Array(Schema.String)),
})
export type SakanaApiModel = typeof SakanaApiModel.Type
const ModelList = Schema.Struct({ data: Schema.Array(SakanaApiModel) })

const FuguSettingsFile = Schema.fromJsonString(
  Schema.Struct({
    env: Schema.optionalKey(
      Schema.Struct({
        ANTHROPIC_AUTH_TOKEN: Schema.optionalKey(Schema.String),
        ANTHROPIC_BASE_URL: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
)

export type SakanaAuthSource = "apiKey" | "cli"

export interface SakanaConnection {
  readonly origin: string
  readonly key: string
  readonly source: SakanaAuthSource
}

export class SakanaError extends Data.TaggedError("SakanaError")<{ readonly message: string }> {}

const normalizeOrigin = (url: string) => url.trim().replace(/\/+$/, "").replace(/\/v1$/, "")

const nonEmpty = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

const unquote = (raw: string): string => {
  const trimmed = raw.trim()
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))
  )
    return trimmed.slice(1, -1).trim()
  return trimmed
}

export const parseEnvFileKey = (content: string): string | null => {
  let found: string | null = null
  for (const line of content.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?SAKANA_API_KEY\s*=\s*(.+?)\s*$/.exec(line)
    if (match?.[1] !== undefined) {
      const candidate = nonEmpty(unquote(match[1]))
      if (candidate !== null) found = candidate
    }
  }
  return found
}

const readEnvFileKey = (path: string) =>
  Effect.promise(() => readFile(path, "utf8").catch(() => null)).pipe(
    Effect.map((content) => (content === null ? null : parseEnvFileKey(content))),
  )

const readFuguSettings = (path: string) =>
  Effect.promise(() => readFile(path, "utf8").catch(() => null)).pipe(
    Effect.map((content) => {
      if (content === null) return null
      const parsed = Schema.decodeUnknownOption(FuguSettingsFile)(content)
      if (Option.isNone(parsed)) return null
      const env = parsed.value.env
      return {
        key: nonEmpty(env?.ANTHROPIC_AUTH_TOKEN),
        origin: nonEmpty(env?.ANTHROPIC_BASE_URL),
      }
    }),
  )

const envOriginOf = (env: NodeJS.ProcessEnv): string | null => {
  const raw = nonEmpty(env["CLAUDE_FUGU_BASE_URL"]) ?? nonEmpty(env["SAKANA_BASE_URL"])
  return raw === null ? null : normalizeOrigin(raw)
}

export const resolveConnection = (
  savedKey: string | null,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): Effect.Effect<SakanaConnection, SakanaError> =>
  Effect.gen(function* () {
    const envOrigin = envOriginOf(env)
    const saved = nonEmpty(savedKey)
    if (saved !== null) {
      return { origin: envOrigin ?? DEFAULT_SAKANA_ORIGIN, key: saved, source: "apiKey" } satisfies SakanaConnection
    }

    const fromEnv = nonEmpty(env["SAKANA_API_KEY"])
    if (fromEnv !== null) {
      return { origin: envOrigin ?? DEFAULT_SAKANA_ORIGIN, key: fromEnv, source: "apiKey" } satisfies SakanaConnection
    }

    const claudeFuguEnvPath = nonEmpty(env["CLAUDE_FUGU_ENV_FILE"]) ?? join(home, ".claude", ".fugu-env")
    const codexHome = nonEmpty(env["CODEX_HOME"]) ?? join(home, ".codex")
    const codexEnvPath = nonEmpty(env["FUGU_ENV_FILE"]) ?? join(codexHome, ".env")
    const settingsPath = nonEmpty(env["CLAUDE_FUGU_SETTINGS_FILE"]) ?? join(home, ".claude", ".fugu-settings.json")

    const settings = yield* readFuguSettings(settingsPath)
    const cliOrigin = envOrigin ?? (settings?.origin ? normalizeOrigin(settings.origin) : DEFAULT_SAKANA_ORIGIN)

    const claudeFuguKey = yield* readEnvFileKey(claudeFuguEnvPath)
    if (claudeFuguKey !== null) {
      return { origin: cliOrigin, key: claudeFuguKey, source: "cli" } satisfies SakanaConnection
    }

    const codexFuguKey = yield* readEnvFileKey(codexEnvPath)
    if (codexFuguKey !== null) {
      return { origin: cliOrigin, key: codexFuguKey, source: "cli" } satisfies SakanaConnection
    }

    if (settings?.key !== null && settings?.key !== undefined) {
      return { origin: cliOrigin, key: settings.key, source: "cli" } satisfies SakanaConnection
    }

    return yield* new SakanaError({
      message:
        "No Sakana API key found. Save one in Settings > Providers > Sakana AI, or configure claude-fugu / SAKANA_API_KEY.",
    })
  })

export const modelsOf = (connection: SakanaConnection) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: () =>
        fetch(`${connection.origin}/v1/models`, {
          headers: { Authorization: `Bearer ${connection.key}` },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        }),
      catch: () => new SakanaError({ message: `Could not reach ${connection.origin}` }),
    })
    if (response.status === 401 || response.status === 403) {
      return yield* new SakanaError({
        message: "Sakana AI refused the API key. Check your key at console.sakana.ai/api-keys.",
      })
    }
    if (!response.ok) return yield* new SakanaError({ message: `${connection.origin} answered ${response.status}` })
    const body = yield* Effect.tryPromise({
      try: () => response.json() as Promise<unknown>,
      catch: () => new SakanaError({ message: `${connection.origin} sent a response HinaCode cannot read` }),
    })
    const decoded = yield* Schema.decodeUnknownEffect(ModelList)(body).pipe(
      Effect.mapError(
        () => new SakanaError({ message: `${connection.origin} sent a model list HinaCode cannot read` }),
      ),
    )
    return decoded.data
  })

export const probe = (
  { savedKey, typedKey }: { readonly savedKey: string | null; readonly typedKey: string | null },
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
) =>
  Effect.gen(function* () {
    const typed = nonEmpty(typedKey)
    const connection: SakanaConnection =
      typed !== null
        ? { origin: envOriginOf(env) ?? DEFAULT_SAKANA_ORIGIN, key: typed, source: "apiKey" }
        : yield* resolveConnection(savedKey, env, home)
    const models = yield* modelsOf(connection)
    return { models: models.length, source: connection.source }
  })

const KNOWN_LABELS: Readonly<Record<string, string>> = {
  "fugu-max": "Fugu Max",
  "fugu-max-v2.0": "Fugu Max v2.0",
  "fugu-max-v1.0": "Fugu Max v1.0",
  "fugu-ultra": "Fugu Ultra",
  "fugu-ultra-v2.0": "Fugu Ultra v2.0",
  "fugu-ultra-v1.1": "Fugu Ultra v1.1",
  "fugu-ultra-v1.0": "Fugu Ultra v1.0",
  "fugu-ultra-20260615": "Fugu Ultra (20260615)",
  fugu: "Fugu",
  "fugu-cyber": "Fugu Cyber",
  "sakana-namazu": "Sakana Namazu",
  "sakana-namazu-v1.0": "Sakana Namazu v1.0",
}

const MODEL_ORDER: ReadonlyArray<string> = [
  "fugu-max",
  "fugu-max-v2.0",
  "fugu-ultra",
  "fugu-ultra-v2.0",
  "fugu",
  "fugu-cyber",
  "fugu-ultra-v1.1",
  "fugu-max-v1.0",
  "fugu-ultra-v1.0",
  "fugu-ultra-20260615",
]

const MODEL_RANK = new Map(MODEL_ORDER.map((id, index) => [id, index]))

export const formatSakanaModelLabel = (id: string): string => {
  const known = KNOWN_LABELS[id]
  if (known !== undefined) return known
  return id
    .split("-")
    .map((part) => {
      if (/^v\d/.test(part)) return part
      if (/^\d{8}$/.test(part)) return `(${part})`
      return part.length === 0 ? part : `${part[0]!.toUpperCase()}${part.slice(1)}`
    })
    .join(" ")
}

const CLAUDE_EFFORTS = new Set(CLAUDE_EFFORT_LEVELS)

export const sakanaEfforts = (model: SakanaApiModel): ReadonlyArray<string> => {
  if (model.reasoning_levels !== undefined) {
    return model.reasoning_levels.filter((effort) => CLAUDE_EFFORTS.has(effort))
  }
  if (model.id === "fugu-ultra-v1.1") return ["high", "xhigh", "max"]
  if (model.id === "fugu" || model.id.startsWith("fugu-")) return ["high", "xhigh"]
  return []
}

export const sakanaModelInfo = (model: SakanaApiModel): ModelInfo => {
  const efforts = sakanaEfforts(model)
  return {
    id: model.id,
    label: model.display_name ?? formatSakanaModelLabel(model.id),
    provider: "sakana",
    efforts,
    defaultEffort: efforts.includes("high") ? "high" : null,
    fastMode: false,
    autoMode: true,
  }
}

export const sakanaModelInfos = (models: ReadonlyArray<SakanaApiModel>): ReadonlyArray<ModelInfo> =>
  models
    .toSorted((a, b) => {
      const rankA = MODEL_RANK.get(a.id) ?? Number.MAX_SAFE_INTEGER
      const rankB = MODEL_RANK.get(b.id) ?? Number.MAX_SAFE_INTEGER
      return rankA - rankB
    })
    .map(sakanaModelInfo)

export const sakanaLaunchEnv = (
  connection: Pick<SakanaConnection, "origin" | "key">,
  model: SakanaApiModel,
  inherited: string | undefined = process.env["CLAUDE_CODE_EXTRA_BODY"],
): Record<string, string> => ({
  ...claudeProxyEnv({
    origin: connection.origin,
    key: connection.key,
    model: model.id,
    efforts: sakanaEfforts(model),
    fastMode: false,
    inheritedExtraBody: inherited,
  }),
  // oxlint-disable-next-line hinacode/no-comments
  // Headers set for another gateway can carry its credentials
  ANTHROPIC_CUSTOM_HEADERS: "",
})
