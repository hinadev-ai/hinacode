import { Option, Schema } from "effect"
import type { LimitWindow, LimitWindowKind, PlanLimits } from "../../../shared/limits.ts"

const Window = Schema.Struct({ utilization: Schema.NullOr(Schema.Number), resets_at: Schema.NullOr(Schema.String) })
type Window = typeof Window.Type
const OptionalWindow = Schema.optional(Schema.NullOr(Window))

const UsageResponse = Schema.Struct({
  subscription_type: Schema.optional(Schema.NullOr(Schema.String)),
  rate_limits_available: Schema.Boolean,
  rate_limits: Schema.NullOr(
    Schema.Struct({
      five_hour: OptionalWindow,
      seven_day: OptionalWindow,
      seven_day_opus: OptionalWindow,
      seven_day_sonnet: OptionalWindow,
      model_scoped: Schema.optional(Schema.Array(Schema.Struct({ ...Window.fields, display_name: Schema.String }))),
    }),
  ),
})
const decodeUsageResponse = Schema.decodeUnknownOption(UsageResponse)

const claudePlanLabels: Record<string, string> = {
  claudemaxsubscription: "Max",
  claudemax5xsubscription: "Max",
  max: "Max",
  maxplan: "Max",
  max5: "Max",
  claudemax20xsubscription: "Ultra",
  max20: "Ultra",
  claudeprosubscription: "Pro",
  pro: "Pro",
  team: "Team",
  enterprise: "Enterprise",
  free: "Free",
}

export const claudePlanLabel = (raw: string | null | undefined): string | undefined => {
  const trimmed = raw?.trim()
  if (!trimmed) return undefined
  const normalized = trimmed.toLowerCase().replace(/[^a-z0-9]/g, "")
  return claudePlanLabels[normalized] ?? trimmed
}

const toWindow = (window: LimitWindowKind, raw: Window | null | undefined): ReadonlyArray<LimitWindow> =>
  raw?.utilization == null ? [] : [{ window, usedPercent: raw.utilization, resetsAt: raw.resets_at }]

export const toPlanLimits = (raw: unknown, readAt: string): PlanLimits | null => {
  const decoded = decodeUsageResponse(raw)
  if (Option.isNone(decoded) || !decoded.value.rate_limits_available || decoded.value.rate_limits === null) return null
  const limits = decoded.value.rate_limits
  const plan = claudePlanLabel(decoded.value.subscription_type)
  const models = limits.model_scoped?.flatMap((model) =>
    toWindow({ kind: "model", name: model.display_name }, model),
  ) ?? [
    ...toWindow({ kind: "model", name: "Opus" }, limits.seven_day_opus),
    ...toWindow({ kind: "model", name: "Sonnet" }, limits.seven_day_sonnet),
  ]
  return {
    windows: [
      ...toWindow({ kind: "session" }, limits.five_hour),
      ...toWindow({ kind: "weekly" }, limits.seven_day),
      ...models,
    ],
    readAt,
    ...(plan !== undefined ? { plan } : {}),
  }
}
