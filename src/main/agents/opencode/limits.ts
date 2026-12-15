import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { Effect, Option, Schema } from "effect"
import type { LimitWindow, PlanLimits } from "../../../shared/limits.ts"
import { clampPercent } from "../../../shared/planLimits.ts"

const AuthFile = Schema.Struct({
  "opencode-go": Schema.optionalKey(Schema.Unknown),
})
const ApiAuth = Schema.Struct({
  type: Schema.Literal("api"),
  key: Schema.String,
})
const StoredKey = Schema.Struct({
  type: Schema.Literal("key"),
  key: Schema.String,
  metadata: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        server: Schema.optionalKey(Schema.Unknown),
      }),
    ),
  ),
})
const UsageWindow = Schema.Struct({
  percent: Schema.Number,
  resetsAt: Schema.String,
})
const UsageResponse = Schema.Struct({
  usage: Schema.Struct({
    rolling: UsageWindow,
    weekly: UsageWindow,
    monthly: UsageWindow,
  }),
})

const decodeAuthFile = Schema.decodeUnknownOption(Schema.fromJsonString(AuthFile))
const decodeApiAuth = Schema.decodeUnknownOption(ApiAuth)
const decodeStoredKey = Schema.decodeUnknownOption(Schema.fromJsonString(StoredKey))
const decodeUsageResponse = Schema.decodeUnknownOption(UsageResponse)

const OPENCODE_GO_USAGE_URL = "https://opencode.ai/zen/go/v1/usage"
const OPENCODE_CONSOLE_URL = "https://opencode.ai/console"
const FETCH_TIMEOUT_MS = 5_000

const parseIsoOrNull = (raw: string): string | null => {
  const ms = Date.parse(raw)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

export const toOpencodePlanLimits = (raw: unknown, readAt: string): PlanLimits | null => {
  const decoded = decodeUsageResponse(raw)
  if (Option.isNone(decoded)) return null
  const { rolling, weekly, monthly } = decoded.value.usage
  const windows: ReadonlyArray<LimitWindow> = [
    {
      window: { kind: "scoped", scope: "Go", period: "session" },
      usedPercent: clampPercent(rolling.percent),
      resetsAt: parseIsoOrNull(rolling.resetsAt),
    },
    {
      window: { kind: "scoped", scope: "Go", period: "weekly" },
      usedPercent: clampPercent(weekly.percent),
      resetsAt: parseIsoOrNull(weekly.resetsAt),
    },
    {
      window: { kind: "scoped", scope: "Go", period: "monthly" },
      usedPercent: clampPercent(monthly.percent),
      resetsAt: parseIsoOrNull(monthly.resetsAt),
    },
  ]
  return { windows, readAt, plan: "Go" }
}

const readStoredApiKey = (databasePath: string, integrationId: "opencode" | "opencode-go"): string | undefined => {
  try {
    const database = new DatabaseSync(databasePath, { readOnly: true })
    try {
      database.exec("PRAGMA busy_timeout = 100")
      const row = database
        .prepare(
          `SELECT value FROM credential
           WHERE integration_id = ? AND active IS NOT 0
           ORDER BY active DESC, time_created DESC, id DESC LIMIT 1`,
        )
        .get(integrationId)
      const value = row && typeof row === "object" && "value" in row ? row.value : undefined
      const stored = typeof value === "string" ? Option.getOrUndefined(decodeStoredKey(value)) : undefined
      const server = stored?.metadata?.server
      if (typeof server === "string") {
        const url = new URL(server)
        if (`${url.origin}${url.pathname.replace(/\/+$/, "")}` !== OPENCODE_CONSOLE_URL) return undefined
      }
      return stored?.key.trim() || undefined
    } finally {
      database.close()
    }
  } catch {
    return undefined
  }
}

export const collectOpencodeGoKeys = async (env: NodeJS.ProcessEnv = process.env): Promise<ReadonlyArray<string>> => {
  const dataHome = env.XDG_DATA_HOME || join(env.HOME || env.USERPROFILE || homedir(), ".local", "share")
  const authPath = join(dataHome, "opencode", "auth.json")
  const contents =
    env.OPENCODE_AUTH_CONTENT ||
    (await readFile(authPath, "utf8").catch(() => "{}"))
  const auth = Option.getOrUndefined(decodeAuthFile(contents))
  const apiAuth = auth ? Option.getOrUndefined(decodeApiAuth(auth["opencode-go"])) : undefined
  const goKey = (apiAuth?.key ?? env.OPENCODE_API_KEY)?.trim()

  const databaseFile = env.OPENCODE_DB ?? "opencode.db"
  const databasePath = resolve(dataHome, "opencode", databaseFile)
  const storedKeys =
    env.OPENCODE_AUTH_CONTENT || databaseFile === ":memory:"
      ? []
      : [readStoredApiKey(databasePath, "opencode"), readStoredApiKey(databasePath, "opencode-go")]

  return [...new Set([...storedKeys, goKey].filter((key): key is string => Boolean(key)))]
}

export const readOpencodePlanLimits = (
  env: NodeJS.ProcessEnv = process.env,
  fetchFn: typeof fetch = fetch,
): Effect.Effect<PlanLimits | null> =>
  Effect.tryPromise(async () => {
    const keys = await collectOpencodeGoKeys(env)
    if (keys.length === 0) return null

    let response: Response | undefined
    for (const key of keys) {
      response = await fetchFn(OPENCODE_GO_USAGE_URL, {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      })
      if (response.status !== 401 && response.status !== 403) break
    }
    if (response === undefined || !response.ok) return null
    const body: unknown = await response.json()
    return toOpencodePlanLimits(body, new Date().toISOString())
  }).pipe(Effect.orElseSucceed(() => null))
