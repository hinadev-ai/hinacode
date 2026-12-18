import { describe, expect, test } from "vitest"
import { createQuitGuard, DEFAULT_QUIT_GUARD_WINDOW_MS } from "./quitGuard.ts"

describe("createQuitGuard", () => {
  test("allows immediate quit when disabled or when no agents are running", () => {
    let time = 1000
    const guard = createQuitGuard({ now: () => time })

    expect(guard.attemptQuit({ enabled: false, runningCount: 3 })).toStrictEqual({ allow: true })
    expect(guard.attemptQuit({ enabled: true, runningCount: 0 })).toStrictEqual({ allow: true })
    expect(guard.attemptQuit({ enabled: true, runningCount: -1 })).toStrictEqual({ allow: true })
  })

  test("arms on the first quit attempt and allows a second attempt within the window", () => {
    let time = 5000
    const guard = createQuitGuard({ now: () => time })

    expect(guard.attemptQuit({ enabled: true, runningCount: 2 })).toStrictEqual({
      allow: false,
      runningCount: 2,
    })

    time += DEFAULT_QUIT_GUARD_WINDOW_MS
    expect(guard.attemptQuit({ enabled: true, runningCount: 2 })).toStrictEqual({ allow: true })

    time += 100
    expect(guard.attemptQuit({ enabled: true, runningCount: 1 })).toStrictEqual({
      allow: false,
      runningCount: 1,
    })
  })

  test("re-arms when the confirmation window has expired", () => {
    let time = 10_000
    const guard = createQuitGuard({ windowMs: 1500, now: () => time })

    expect(guard.attemptQuit({ enabled: true, runningCount: 1 })).toStrictEqual({
      allow: false,
      runningCount: 1,
    })

    time += 1501
    expect(guard.attemptQuit({ enabled: true, runningCount: 3 })).toStrictEqual({
      allow: false,
      runningCount: 3,
    })

    time += 500
    expect(guard.attemptQuit({ enabled: true, runningCount: 3 })).toStrictEqual({ allow: true })
  })

  test("clears armed state on reset, disable, or when runningCount drops to zero", () => {
    let time = 20_000
    const guard = createQuitGuard({ windowMs: 1500, now: () => time })

    expect(guard.attemptQuit({ enabled: true, runningCount: 2 })).toStrictEqual({
      allow: false,
      runningCount: 2,
    })
    guard.reset()
    time += 200
    expect(guard.attemptQuit({ enabled: true, runningCount: 2 })).toStrictEqual({
      allow: false,
      runningCount: 2,
    })

    expect(guard.attemptQuit({ enabled: false, runningCount: 2 })).toStrictEqual({ allow: true })
    time += 200
    expect(guard.attemptQuit({ enabled: true, runningCount: 2 })).toStrictEqual({
      allow: false,
      runningCount: 2,
    })

    expect(guard.attemptQuit({ enabled: true, runningCount: 0 })).toStrictEqual({ allow: true })
    time += 200
    expect(guard.attemptQuit({ enabled: true, runningCount: 1 })).toStrictEqual({
      allow: false,
      runningCount: 1,
    })
  })

  test("re-arms safely if the clock moves backwards", () => {
    let time = 5000
    const guard = createQuitGuard({ windowMs: 1500, now: () => time })

    expect(guard.attemptQuit({ enabled: true, runningCount: 2 })).toStrictEqual({
      allow: false,
      runningCount: 2,
    })

    time = 4000
    expect(guard.attemptQuit({ enabled: true, runningCount: 2 })).toStrictEqual({
      allow: false,
      runningCount: 2,
    })

    time = 4500
    expect(guard.attemptQuit({ enabled: true, runningCount: 2 })).toStrictEqual({ allow: true })
  })
})
