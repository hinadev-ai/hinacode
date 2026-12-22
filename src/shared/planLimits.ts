import { type AccountLimits, type AgentProfile, ProviderId } from "./agent.ts"
import type { LimitWindow, LimitWindowKind, LimitWindowPeriod, PlanLimits } from "./limits.ts"

const minuteMs = 60_000
const hourMinutes = 60
const dayMinutes = 24 * hourMinutes

const unit = (locale: string, value: number, name: "day" | "hour" | "minute") =>
  new Intl.NumberFormat(locale, { style: "unit", unit: name, unitDisplay: "narrow" }).format(value)

export function formatMinutes(total: number, locale: string): string {
  const days = Math.floor(total / dayMinutes)
  const hours = Math.floor((total % dayMinutes) / hourMinutes)
  const minutes = total % hourMinutes
  if (days > 0) return `${unit(locale, days, "day")} ${unit(locale, hours, "hour")}`
  if (hours > 0) return `${unit(locale, hours, "hour")} ${unit(locale, minutes, "minute")}`
  return unit(locale, minutes, "minute")
}

export const formatResetIn = (resetsAt: string, now: number, locale: string) =>
  formatMinutes(Math.max(0, Math.floor((Date.parse(resetsAt) - now) / minuteMs)), locale)

export const formatResetCountdown = (resetsAt: string | null, now: number, locale: string): string | null => {
  if (resetsAt === null) return null
  const at = Date.parse(resetsAt)
  if (!Number.isFinite(at) || at <= now) return null
  return formatMinutes(Math.floor((at - now) / minuteMs), locale)
}

export const clampPercent = (value: number): number => (Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0)

export const remainingPercent = (window: Pick<LimitWindow, "usedPercent">): number =>
  Math.round(100 - clampPercent(window.usedPercent))

export type UsageTone = "healthy" | "attention" | "danger"

export const usageTone = (remaining: number): UsageTone =>
  remaining <= 0 ? "danger" : remaining <= 15 ? "attention" : "healthy"

const compactPeriod = (period: LimitWindowPeriod, locale: string, fallback?: string): string | null => {
  switch (period) {
    case "session":
      return unit(locale, 5, "hour")
    case "weekly":
      return unit(locale, 7, "day")
    case "monthly":
      return unit(locale, 30, "day")
    case "other":
      return fallback ?? null
  }
}

export const compactWindowLabel = (window: LimitWindowKind, locale: string): string => {
  switch (window.kind) {
    case "session":
      return unit(locale, 5, "hour")
    case "weekly":
      return unit(locale, 7, "day")
    case "monthly":
      return unit(locale, 30, "day")
    case "model":
      return `${unit(locale, 7, "day")} · ${window.name}`
    case "scoped": {
      const suffix = compactPeriod(window.period, locale, window.label)
      return suffix === null ? window.scope : `${window.scope} · ${suffix}`
    }
    case "minutes":
      if (window.minutes > 0 && window.minutes % dayMinutes === 0) {
        return unit(locale, window.minutes / dayMinutes, "day")
      }
      if (window.minutes > 0 && window.minutes % hourMinutes === 0) {
        return unit(locale, window.minutes / hourMinutes, "hour")
      }
      return formatMinutes(window.minutes, locale)
  }
}

const usageProviderRank: Record<ProviderId, number> = {
  claude: 0,
  antigravity: 1,
  codex: 2,
  muse: 3,
  opencode: 4,
  magpie: 5,
  pi: 6,
  sakana: 7,
  grok: 8,
}

export const usageProviderOrder: ReadonlyArray<ProviderId> = [...ProviderId.literals].sort(
  (a, b) => usageProviderRank[a] - usageProviderRank[b],
)

export const sortAccountLimits = (entries: ReadonlyArray<AccountLimits>): ReadonlyArray<AccountLimits> =>
  entries
    .filter((entry) => entry.limits !== null && entry.limits.windows.length > 0)
    .sort((a, b) => {
      const rank = usageProviderOrder.indexOf(a.provider) - usageProviderOrder.indexOf(b.provider)
      if (rank !== 0) return rank
      if (a.accountId === null && b.accountId !== null) return -1
      if (a.accountId !== null && b.accountId === null) return 1
      return (a.accountId ?? "").localeCompare(b.accountId ?? "")
    })

export interface UsageAccountEntry {
  readonly accountId: string | null
  readonly accountName: string
  readonly showAccountName: boolean
  readonly limits: PlanLimits
}

export interface UsageProviderGroup {
  readonly provider: ProviderId
  readonly accounts: ReadonlyArray<UsageAccountEntry>
}

export const groupAccountLimits = (input: {
  readonly entries: ReadonlyArray<AccountLimits>
  readonly profiles: ReadonlyArray<AgentProfile>
  readonly defaultAccountNames: Partial<Record<ProviderId, string | null>>
  readonly defaultLabel: string
}): ReadonlyArray<UsageProviderGroup> => {
  const profileOrder = new Map<string, number>()
  const profileById = new Map<string, AgentProfile>()
  for (const [index, profile] of input.profiles.entries()) {
    profileOrder.set(profile.id, index)
    profileById.set(profile.id, profile)
  }

  const byProvider = new Map<ProviderId, Array<AccountLimits>>()
  for (const entry of input.entries) {
    if (entry.limits === null || entry.limits.windows.length === 0) continue
    const list = byProvider.get(entry.provider)
    if (list === undefined) byProvider.set(entry.provider, [entry])
    else list.push(entry)
  }

  const groups: Array<UsageProviderGroup> = []
  for (const provider of usageProviderOrder) {
    const providerEntries = byProvider.get(provider)
    if (providerEntries === undefined || providerEntries.length === 0) continue

    const ordered = [...providerEntries].sort((a, b) => {
      if (a.accountId === null && b.accountId !== null) return -1
      if (a.accountId !== null && b.accountId === null) return 1
      if (a.accountId === null && b.accountId === null) return 0
      const orderA = profileOrder.get(a.accountId!) ?? Number.MAX_SAFE_INTEGER
      const orderB = profileOrder.get(b.accountId!) ?? Number.MAX_SAFE_INTEGER
      if (orderA !== orderB) return orderA - orderB
      return a.accountId!.localeCompare(b.accountId!)
    })

    const hasProfiles = input.profiles.some((profile) => profile.provider === provider)
    const defaultName = input.defaultAccountNames[provider]?.trim() || input.defaultLabel
    const multiple = ordered.length > 1 || hasProfiles

    const accounts: ReadonlyArray<UsageAccountEntry> = ordered.flatMap((entry) => {
      if (entry.limits === null) return []
      const accountName =
        entry.accountId === null ? defaultName : (profileById.get(entry.accountId)?.name ?? entry.accountId)
      return [
        {
          accountId: entry.accountId,
          accountName,
          showAccountName: multiple || entry.accountId !== null,
          limits: entry.limits,
        },
      ]
    })

    if (accounts.length > 0) groups.push({ provider, accounts })
  }
  return groups
}

export const msUntilNextReset = (limits: ReadonlyArray<AccountLimits>, now: number): number | undefined => {
  const ahead = limits
    .flatMap((entry) => entry.limits?.windows ?? [])
    .flatMap((window) => (window.resetsAt === null ? [] : [Date.parse(window.resetsAt) - now]))
    .filter((ms) => ms > 0)
  return ahead.length === 0 ? undefined : Math.min(...ahead)
}

export const mostUsed = (windows: ReadonlyArray<LimitWindow>) =>
  windows.reduce<LimitWindow | undefined>(
    (top, window) => (top === undefined || window.usedPercent > top.usedPercent ? window : top),
    undefined,
  )

const blocks = (window: LimitWindow, model: string) => {
  if (window.usedPercent < 100) return false
  switch (window.window.kind) {
    case "model":
      return model.toLowerCase().includes(window.window.name.toLowerCase())
    case "scoped":
      return model
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .includes(window.window.scope.toLowerCase())
    case "session":
    case "weekly":
    case "monthly":
    case "minutes":
      return true
  }
}

const resetsLater = (a: LimitWindow, b: LimitWindow) =>
  a.resetsAt === null || (b.resetsAt !== null && a.resetsAt > b.resetsAt)

export const spentWindow = (windows: ReadonlyArray<LimitWindow>, model: string) =>
  windows
    .filter((window) => blocks(window, model))
    .reduce<LimitWindow | undefined>(
      (last, window) => (last === undefined || resetsLater(window, last) ? window : last),
      undefined,
    )

export interface AccountOption {
  readonly id: string | null
  readonly name: string
  readonly mostUsed: LimitWindow | undefined
  readonly spent: LimitWindow | undefined
}

export const accountOptions = (
  thread: { readonly provider: ProviderId; readonly model: string },
  defaultName: string,
  profiles: ReadonlyArray<AgentProfile>,
  limits: ReadonlyArray<AccountLimits>,
): ReadonlyArray<AccountOption> =>
  [{ id: null, name: defaultName }, ...profiles.filter((profile) => profile.provider === thread.provider)].map(
    ({ id, name }) => {
      const windows =
        limits.find((entry) => entry.provider === thread.provider && entry.accountId === id)?.limits?.windows ?? []
      return { id, name, mostUsed: mostUsed(windows), spent: spentWindow(windows, thread.model) }
    },
  )
