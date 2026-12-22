import { execFile } from "node:child_process"
import { homedir } from "node:os"
import { promisify } from "node:util"
import { Effect, Option, Schema } from "effect"
import type { LimitWindow, LimitWindowPeriod, PlanLimits } from "../../../shared/limits.ts"
import { clampPercent } from "../../../shared/planLimits.ts"

const execFileAsync = promisify(execFile)

const UsageBucket = Schema.Struct({
  id: Schema.String,
  name: Schema.optionalKey(Schema.String),
  window: Schema.optionalKey(Schema.String),
  remaining_fraction: Schema.optionalKey(Schema.Number),
  reset_time: Schema.optionalKey(Schema.String),
})

const UsageOutput = Schema.Struct({
  status: Schema.String,
  command: Schema.Struct({
    name: Schema.Literal("usage"),
    data: Schema.Struct({
      tier: Schema.optionalKey(Schema.String),
      plan: Schema.optionalKey(Schema.String),
      groups: Schema.Array(
        Schema.Struct({
          name: Schema.optionalKey(Schema.String),
          buckets: Schema.optionalKey(Schema.Array(UsageBucket)),
        }),
      ),
    }),
  }),
})

const decodeUsageOutput = Schema.decodeUnknownOption(Schema.fromJsonString(UsageOutput))

const periodFor = (raw: string | undefined): LimitWindowPeriod => {
  switch (raw) {
    case "5h":
      return "session"
    case "weekly":
      return "weekly"
    case "monthly":
      return "monthly"
    default:
      return "other"
  }
}

const periodRank: Record<LimitWindowPeriod, number> = {
  session: 0,
  weekly: 1,
  monthly: 2,
  other: 3,
}

const scopeNameFor = (groupName: string | undefined): string => {
  const trimmed = groupName?.trim() ?? ""
  if (trimmed === "") return "Antigravity"
  if (/^gemini\b/i.test(trimmed)) return "Gemini"
  if (/^claude\b/i.test(trimmed)) return "Claude"
  return trimmed
}

const groupRank = (scope: string, bucketId: string): number => {
  if (/gemini/i.test(scope) || bucketId.startsWith("gemini")) return 0
  if (/claude|gpt/i.test(scope) || bucketId.startsWith("3p")) return 1
  return 2
}

const parseResetTime = (raw: string | undefined): string | null => {
  if (raw === undefined || raw.trim() === "") return null
  const ms = Date.parse(raw)
  if (!Number.isFinite(ms) || ms <= 0) return null
  return new Date(ms).toISOString()
}

export const toAntigravityPlanLimits = (stdout: string, readAt: string): PlanLimits | null => {
  const decoded = decodeUsageOutput(stdout.trim())
  if (Option.isNone(decoded) || decoded.value.status !== "SUCCESS") return null

  const ranked: Array<{ readonly groupOrder: number; readonly periodOrder: number; readonly window: LimitWindow }> = []
  for (const group of decoded.value.command.data.groups) {
    const scope = scopeNameFor(group.name)
    for (const bucket of group.buckets ?? []) {
      const fraction = bucket.remaining_fraction
      if (fraction === undefined || !Number.isFinite(fraction)) continue
      const period = periodFor(bucket.window)
      const label = period === "other" ? bucket.name?.trim() || undefined : undefined
      ranked.push({
        groupOrder: groupRank(scope, bucket.id),
        periodOrder: periodRank[period],
        window: {
          window: {
            kind: "scoped",
            scope,
            period,
            ...(label !== undefined ? { label } : {}),
          },
          usedPercent: clampPercent((1 - fraction) * 100),
          resetsAt: parseResetTime(bucket.reset_time),
        },
      })
    }
  }

  if (ranked.length === 0) return null
  ranked.sort((a, b) => a.groupOrder - b.groupOrder || a.periodOrder - b.periodOrder)
  const rawPlan = (decoded.value.command.data.plan ?? decoded.value.command.data.tier)?.trim()
  return {
    windows: ranked.map((entry) => entry.window),
    readAt,
    ...(rawPlan ? { plan: rawPlan } : {}),
  }
}

export const readAntigravityPlanLimits = (binary: Effect.Effect<string, unknown>) =>
  Effect.gen(function* () {
    const path = yield* binary
    const { stdout } = yield* Effect.tryPromise(() =>
      execFileAsync(path, ["usage", "--json"], {
        cwd: homedir(),
        timeout: 30_000,
        killSignal: "SIGKILL",
        env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
      }),
    )
    const readAt = new Date().toISOString()
    return toAntigravityPlanLimits(stdout, readAt)
  }).pipe(Effect.orElseSucceed(() => null))
