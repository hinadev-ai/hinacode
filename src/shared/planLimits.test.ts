import { describe, expect, test } from "@effect/vitest"
import type { LimitWindow } from "./limits.ts"
import {
  compactWindowLabel,
  formatResetCountdown,
  formatResetIn,
  groupAccountLimits,
  msUntilNextReset,
  remainingPercent,
  sortAccountLimits,
  spentWindow,
  usageTone,
} from "./planLimits.ts"

const now = Date.parse("2026-10-12T12:00:00.000Z")
const inSeconds = (seconds: number) => new Date(now + seconds * 1000).toISOString()
const minute = 60
const hour = 60 * minute
const day = 24 * hour

describe("formatResetIn", () => {
  test.each([
    [-30, "0m"],
    [59, "0m"],
    [45 * minute, "45m"],
    [hour - 1, "59m"],
    [hour, "1h 0m"],
    [3 * hour + 12 * minute + 30, "3h 12m"],
    [day - 1, "23h 59m"],
    [day, "1d 0h"],
    [2 * day + 6 * hour + 59 * minute, "2d 6h"],
  ])("%is ahead reads %s", (seconds, expected) => {
    expect(formatResetIn(inSeconds(seconds), now, "en")).toBe(expected)
  })

  test("uses the locale's units", () => {
    expect(formatResetIn(inSeconds(2 * day + 6 * hour), now, "zh-TW")).toBe("2 天 6 小時")
  })
})

describe("spentWindow", () => {
  const session: LimitWindow = { window: { kind: "session" }, usedPercent: 100, resetsAt: inSeconds(2 * hour) }
  const weekly: LimitWindow = { window: { kind: "weekly" }, usedPercent: 100, resetsAt: inSeconds(3 * day) }
  const fable: LimitWindow = { window: { kind: "model", name: "Fable" }, usedPercent: 100, resetsAt: inSeconds(day) }
  const roomy: LimitWindow = { ...weekly, usedPercent: 99.5 }

  test("is undefined while every window has room", () => {
    expect(spentWindow([{ ...session, usedPercent: 80 }, roomy], "claude-sonnet-5-5")).toBeUndefined()
  })

  test("is the spent window that resets last", () => {
    expect(spentWindow([session, roomy], "claude-sonnet-5-5")).toBe(session)
    expect(spentWindow([session, weekly], "claude-sonnet-5-5")).toBe(weekly)
    expect(spentWindow([{ ...session, resetsAt: null }, weekly], "claude-sonnet-5-5")?.resetsAt).toBeNull()
  })

  test("counts a model's window only for that model", () => {
    expect(spentWindow([fable], "claude-fable-5-1")).toBe(fable)
    expect(spentWindow([fable], "claude-sonnet-5-5")).toBeUndefined()
  })
})

const resetIn = (seconds: number | null): LimitWindow => ({
  window: { kind: "session" },
  usedPercent: 40,
  resetsAt: seconds === null ? null : inSeconds(seconds),
})
const limits = (...windows: ReadonlyArray<LimitWindow>) => ({ windows, readAt: inSeconds(0) })

describe("msUntilNextReset", () => {
  test("is the time until the soonest window of any account resets", () => {
    expect(
      msUntilNextReset(
        [
          { provider: "claude", accountId: null, limits: limits(resetIn(3 * day), resetIn(2 * hour)) },
          { provider: "codex", accountId: null, limits: limits(resetIn(hour)) },
        ],
        now,
      ),
    ).toBe(hour * 1000)
  })

  test("skips windows that already reset or never do, and accounts without limits", () => {
    expect(
      msUntilNextReset(
        [
          { provider: "claude", accountId: null, limits: limits(resetIn(-minute), resetIn(null)) },
          { provider: "codex", accountId: null, limits: null },
        ],
        now,
      ),
    ).toBeUndefined()
  })
})

describe("remainingPercent and usageTone", () => {
  test("converts clamped usedPercent to remaining percent and tone", () => {
    expect(remainingPercent({ usedPercent: 0 })).toBe(100)
    expect(remainingPercent({ usedPercent: 41.6 })).toBe(58)
    expect(remainingPercent({ usedPercent: 100 })).toBe(0)
    expect(remainingPercent({ usedPercent: 120 })).toBe(0)
    expect(remainingPercent({ usedPercent: -5 })).toBe(100)
    expect(usageTone(100)).toBe("healthy")
    expect(usageTone(16)).toBe("healthy")
    expect(usageTone(15)).toBe("attention")
    expect(usageTone(1)).toBe("attention")
    expect(usageTone(0)).toBe("danger")
  })
})

describe("compactWindowLabel", () => {
  test("formats standard, model, scoped, and minute windows", () => {
    expect(compactWindowLabel({ kind: "session" }, "en")).toBe("5h")
    expect(compactWindowLabel({ kind: "weekly" }, "en")).toBe("7d")
    expect(compactWindowLabel({ kind: "monthly" }, "en")).toBe("30d")
    expect(compactWindowLabel({ kind: "model", name: "Fable" }, "en")).toBe("7d · Fable")
    expect(compactWindowLabel({ kind: "scoped", scope: "Gemini", period: "session" }, "en")).toBe("Gemini · 5h")
    expect(compactWindowLabel({ kind: "scoped", scope: "Gemini", period: "weekly" }, "en")).toBe("Gemini · 7d")
    expect(compactWindowLabel({ kind: "scoped", scope: "Go", period: "monthly" }, "en")).toBe("Go · 30d")
    expect(compactWindowLabel({ kind: "scoped", scope: "Antigravity", period: "other", label: "Quota" }, "en")).toBe(
      "Antigravity · Quota",
    )
    expect(compactWindowLabel({ kind: "minutes", minutes: 60 }, "en")).toBe("1h")
    expect(compactWindowLabel({ kind: "minutes", minutes: 90 }, "en")).toBe("1h 30m")
  })
})

describe("formatResetCountdown", () => {
  test("omits null, invalid, or past reset timestamps", () => {
    expect(formatResetCountdown(null, now, "en")).toBeNull()
    expect(formatResetCountdown("not-a-date", now, "en")).toBeNull()
    expect(formatResetCountdown(inSeconds(0), now, "en")).toBeNull()
    expect(formatResetCountdown(inSeconds(-minute), now, "en")).toBeNull()
    expect(formatResetCountdown(inSeconds(4 * hour + 24 * minute), now, "en")).toBe("4h 24m")
  })
})

describe("sortAccountLimits", () => {
  test("drops empty entries and orders providers cleanly", () => {
    const sorted = sortAccountLimits([
      { provider: "codex", accountId: null, limits: limits(resetIn(hour)) },
      { provider: "pi", accountId: null, limits: null },
      { provider: "claude", accountId: "work", limits: limits(resetIn(hour)) },
      { provider: "antigravity", accountId: null, limits: limits(resetIn(hour)) },
      { provider: "claude", accountId: null, limits: limits(resetIn(hour)) },
      { provider: "muse", accountId: null, limits: limits() },
    ])
    expect(sorted.map((entry) => `${entry.provider}:${entry.accountId ?? "default"}`)).toStrictEqual([
      "claude:default",
      "claude:work",
      "antigravity:default",
      "codex:default",
    ])
  })
})

describe("groupAccountLimits", () => {
  test("groups multi-account providers with default account first and added profiles in order", () => {
    const groups = groupAccountLimits({
      entries: [
        { provider: "codex", accountId: null, limits: limits(resetIn(hour)) },
        { provider: "claude", accountId: "b", limits: limits(resetIn(hour)) },
        { provider: "claude", accountId: null, limits: limits(resetIn(hour)) },
        { provider: "claude", accountId: "a", limits: limits(resetIn(hour)) },
        { provider: "antigravity", accountId: null, limits: limits(resetIn(hour)) },
      ],
      profiles: [
        { id: "a", provider: "claude", name: "Work", configDir: "/tmp/a", binary: "claude" },
        { id: "b", provider: "claude", name: "Team", configDir: "/tmp/b", binary: "claude" },
      ],
      defaultAccountNames: { claude: "Personal" },
      defaultLabel: "Default",
    })
    expect(groups.map((group) => group.provider)).toStrictEqual(["claude", "antigravity", "codex"])
    expect(
      groups[0]?.accounts.map((account) => ({
        id: account.accountId,
        name: account.accountName,
        show: account.showAccountName,
      })),
    ).toStrictEqual([
      { id: null, name: "Personal", show: true },
      { id: "a", name: "Work", show: true },
      { id: "b", name: "Team", show: true },
    ])
    expect(groups[1]?.accounts[0]?.showAccountName).toBe(false)
    expect(groups[2]?.accounts[0]?.showAccountName).toBe(false)
  })

  test("shows account name when a provider has added profiles even if only one has limits", () => {
    const groups = groupAccountLimits({
      entries: [
        { provider: "claude", accountId: null, limits: null },
        { provider: "claude", accountId: "work", limits: limits(resetIn(hour)) },
      ],
      profiles: [{ id: "work", provider: "claude", name: "Work", configDir: "/tmp/work", binary: "claude" }],
      defaultAccountNames: {},
      defaultLabel: "Default",
    })
    expect(groups[0]?.accounts[0]).toMatchObject({
      accountId: "work",
      accountName: "Work",
      showAccountName: true,
    })
  })
})
