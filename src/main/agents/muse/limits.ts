import type { PlanLimits } from "../../../shared/limits.ts"
import type { SubscriptionUsage } from "./protocol.ts"

const SESSION_MINUTES = 5 * 60

const iso = (ms: number) => new Date(ms).toISOString()

export const toPlanLimits = ({ tier, window, weekly, observedAtMs }: SubscriptionUsage): PlanLimits => {
  const plan = tier !== undefined && /[a-zA-Z]/.test(tier) ? tier.trim() : undefined
  return {
    windows: [
      {
        window:
          window.windowDurationMins === SESSION_MINUTES
            ? { kind: "session" }
            : { kind: "minutes", minutes: window.windowDurationMins },
        usedPercent: window.usedPercent,
        resetsAt: iso(window.resetsAtMs),
      },
      { window: { kind: "weekly" }, usedPercent: weekly.usedPercent, resetsAt: iso(weekly.resetsAtMs) },
    ],
    readAt: iso(observedAtMs),
    ...(plan !== undefined ? { plan } : {}),
  }
}
