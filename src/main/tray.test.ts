import type { Menu, MenuItemConstructorOptions } from "electron"
import { describe, expect, test, vi } from "vitest"
import type { TrayThreadItem } from "../shared/domain.ts"
import {
  buildDockTemplate,
  buildTrayTemplate,
  createTrayController,
  formatMutedTime,
  isMuted,
  TRAY_ICON_DATA_URL,
  type TrayActions,
  type TrayInstance,
  type TrayState,
  traySummary,
  trayTooltip,
} from "./tray.ts"

const image = { setTemplateImage: vi.fn() }
vi.mock("electron", () => ({ nativeImage: { createFromBuffer: () => image } }))

const makeActions = (): TrayActions => ({
  revealThread: vi.fn(),
  newThread: vi.fn(),
  muteNotifications: vi.fn(),
  unmuteNotifications: vi.fn(),
  showApp: vi.fn(),
  openSettings: vi.fn(),
  checkUpdates: vi.fn(),
  quit: vi.fn(),
})

const makeItem = (index: number, status: TrayThreadItem["status"]): TrayThreadItem => ({
  id: `${status}-${index}`,
  title: `Thread ${index}`,
  project: `project-${index}`,
  status,
  detail: status === "attention" ? "Awaiting approval" : "Running tests",
})

describe("tray menu builders", () => {
  test("exports a valid 18x18 PNG data URL for the monochrome HinaCode mark", () => {
    expect(TRAY_ICON_DATA_URL.startsWith("data:image/png;base64,")).toBe(true)
    const png = Buffer.from(TRAY_ICON_DATA_URL.slice("data:image/png;base64,".length), "base64")
    expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a")
    expect(png.readUInt32BE(16)).toBe(18)
    expect(png.readUInt32BE(20)).toBe(18)
  })

  test("shows a project's icon beside its thread and leaves the others without one", () => {
    const items = [{ ...makeItem(1, "attention"), icon: "data:image/png;base64,AAAA" }, makeItem(2, "attention")]
    const template = buildTrayTemplate(
      { attentionCount: 2, runningCount: 0, items, locale: "en", mutedUntil: null },
      makeActions(),
    )
    expect(template.find(({ label }) => label?.startsWith("Thread 1"))?.icon).toBe(image)
    expect(template.find(({ label }) => label?.startsWith("Thread 2"))).not.toHaveProperty("icon")
  })

  test("formats status summary and tooltip for all states", () => {
    expect(traySummary({ attentionCount: 0, runningCount: 0, locale: "en" })).toBe("All caught up")
    expect(traySummary({ attentionCount: 3, runningCount: 0, locale: "en" })).toBe("3 need attention")
    expect(traySummary({ attentionCount: 0, runningCount: 2, locale: "en" })).toBe("2 working")
    expect(traySummary({ attentionCount: 3, runningCount: 2, locale: "en" })).toBe("3 need attention · 2 working")
    expect(trayTooltip({ attentionCount: 2, runningCount: 1, locale: "en" })).toBe(
      "HinaCode — 2 need attention · 1 working",
    )
  })

  test("builds tray template with capped attention (8) and working (5) threads and wired actions", () => {
    const actions = makeActions()
    const items: Array<TrayThreadItem> = [
      ...Array.from({ length: 10 }, (_, i) => makeItem(i + 1, "attention")),
      ...Array.from({ length: 7 }, (_, i) => makeItem(i + 1, "working")),
    ]
    const state: TrayState = { attentionCount: 10, runningCount: 7, items, locale: "en", mutedUntil: null }
    const template = buildTrayTemplate(state, actions)

    expect(template[0]).toMatchObject({ label: "10 need attention · 7 working", enabled: false })

    const attentionLabels = template.filter(
      (item) => item.label?.startsWith("Thread ") && item.sublabel === "Awaiting approval",
    )
    const workingLabels = template.filter(
      (item) => item.label?.startsWith("Thread ") && item.sublabel === "Running tests",
    )
    expect(attentionLabels).toHaveLength(8)
    expect(workingLabels).toHaveLength(5)
    expect(attentionLabels[0]?.label).toBe("Thread 1 — project-1")

    const firstAttention = attentionLabels[0]
    firstAttention?.click?.({} as never, undefined, {} as never)
    expect(actions.revealThread).toHaveBeenCalledWith("attention-1")

    const clickByLabel = (label: string) =>
      template.find((entry) => entry.label === label)?.click?.({} as never, undefined, {} as never)

    clickByLabel("New thread")
    clickByLabel("Mute notifications for 1 hour")
    clickByLabel("Show HinaCode")
    clickByLabel("Settings…")
    clickByLabel("Check for updates…")
    clickByLabel("Quit HinaCode")

    expect(actions.newThread).toHaveBeenCalledTimes(1)
    expect(actions.muteNotifications).toHaveBeenCalledTimes(1)
    expect(actions.unmuteNotifications).not.toHaveBeenCalled()
    expect(actions.showApp).toHaveBeenCalledTimes(1)
    expect(actions.openSettings).toHaveBeenCalledTimes(1)
    expect(actions.checkUpdates).toHaveBeenCalledTimes(1)
    expect(actions.quit).toHaveBeenCalledTimes(1)
  })

  test("shows muted header, tooltip, and resume item while Do Not Disturb is active", () => {
    const now = Date.parse("2026-12-15T15:00:00.000Z")
    const future = "2026-12-15T16:30:00.000Z"
    const past = "2026-12-15T14:00:00.000Z"
    const expectedTime = formatMutedTime(future, "en")

    expect(isMuted(null, now)).toBe(false)
    expect(isMuted("invalid", now)).toBe(false)
    expect(isMuted(past, now)).toBe(false)
    expect(isMuted(future, now)).toBe(true)

    expect(trayTooltip({ attentionCount: 0, runningCount: 0, locale: "en", mutedUntil: future }, now)).toBe(
      `HinaCode — All caught up · Muted until ${expectedTime}`,
    )
    expect(trayTooltip({ attentionCount: 0, runningCount: 0, locale: "en", mutedUntil: past }, now)).toBe(
      "HinaCode — All caught up",
    )

    const actions = makeActions()
    const state: TrayState = {
      attentionCount: 0,
      runningCount: 1,
      items: [makeItem(1, "working")],
      locale: "en",
      mutedUntil: future,
    }
    const trayTemplate = buildTrayTemplate(state, actions, now)
    expect(trayTemplate[0]).toMatchObject({ label: "1 working", enabled: false })
    expect(trayTemplate[1]).toMatchObject({ label: `Muted until ${expectedTime}`, enabled: false })
    expect(trayTemplate.some((entry) => entry.label === "Mute notifications for 1 hour")).toBe(false)

    const unmuteEntry = trayTemplate.find((entry) => entry.label === "Resume notifications")
    expect(unmuteEntry).toBeDefined()
    unmuteEntry?.click?.({} as never, undefined, {} as never)
    expect(actions.unmuteNotifications).toHaveBeenCalledTimes(1)

    const dockTemplate = buildDockTemplate(state, actions, now)
    expect(dockTemplate[1]).toMatchObject({ label: `Muted until ${expectedTime}`, enabled: false })
    expect(dockTemplate.some((entry) => entry.label === "Resume notifications")).toBe(true)

    const expiredTemplate = buildTrayTemplate({ ...state, mutedUntil: past }, actions, now)
    expect(expiredTemplate.some((entry) => entry.label?.startsWith("Muted until"))).toBe(false)
    expect(expiredTemplate.some((entry) => entry.label === "Mute notifications for 1 hour")).toBe(true)
  })

  test("builds dock template without quit or show items", () => {
    const actions = makeActions()
    const state: TrayState = {
      attentionCount: 1,
      runningCount: 0,
      items: [makeItem(1, "attention")],
      locale: "en",
      mutedUntil: null,
    }
    const template = buildDockTemplate(state, actions)

    expect(template.some((item) => item.label === "1 needs attention")).toBe(true)
    expect(template.some((item) => item.label === "Thread 1 — project-1")).toBe(true)
    expect(template.some((item) => item.label === "New thread")).toBe(true)
    expect(template.some((item) => item.label === "Mute notifications for 1 hour")).toBe(true)
    expect(template.some((item) => item.label === "Settings…")).toBe(true)
    expect(template.some((item) => item.label === "Quit HinaCode")).toBe(false)
    expect(template.some((item) => item.label === "Show HinaCode")).toBe(false)
  })
})

describe("createTrayController", () => {
  test("creates and destroys the darwin tray when menuBarIcon toggles and syncs title, tooltip, and dock menu", () => {
    const actions = makeActions()
    const created: Array<{
      titles: Array<string>
      tooltips: Array<string>
      menus: Array<unknown>
      destroyed: boolean
    }> = []
    const dockMenus: Array<unknown> = []

    const clock = Date.parse("2026-12-15T15:00:00.000Z")
    const controller = createTrayController({
      actions,
      platform: "darwin",
      now: () => clock,
      buildMenu: (template: ReadonlyArray<MenuItemConstructorOptions>) => template as unknown as Menu,
      setDockMenu: (menu) => dockMenus.push(menu),
      createTray: (): TrayInstance => {
        const record = {
          titles: [] as Array<string>,
          tooltips: [] as Array<string>,
          menus: [] as Array<unknown>,
          destroyed: false,
        }
        created.push(record)
        return {
          setTitle: (title) => record.titles.push(title),
          setToolTip: (tip) => record.tooltips.push(tip),
          setContextMenu: (menu) => record.menus.push(menu),
          destroy: () => {
            record.destroyed = true
          },
        }
      },
    })

    controller.setEnabled(true)
    expect(created).toHaveLength(1)
    expect(created[0]?.titles.at(-1)).toBe("")
    expect(created[0]?.tooltips.at(-1)).toBe("HinaCode — All caught up")

    controller.sync({
      attentionCount: 2,
      runningCount: 1,
      items: [makeItem(1, "attention"), makeItem(2, "working")],
    })
    expect(created[0]?.titles.at(-1)).toBe("2")
    expect(created[0]?.tooltips.at(-1)).toBe("HinaCode — 2 need attention · 1 working")
    expect(dockMenus.length).toBeGreaterThanOrEqual(2)

    controller.setEnabled(false)
    expect(created[0]?.destroyed).toBe(true)

    controller.sync({ attentionCount: 0, runningCount: 0, items: [] })
    expect(dockMenus.length).toBeGreaterThanOrEqual(3)

    controller.setEnabled(true)
    expect(created).toHaveLength(2)
    expect(created[1]?.titles.at(-1)).toBe("")

    const future = "2026-12-15T16:00:00.000Z"
    controller.setMutedUntil(future)
    expect(created[1]?.tooltips.at(-1)).toContain("Muted until ")
    const mutedMenu = created[1]?.menus.at(-1) as ReadonlyArray<MenuItemConstructorOptions>
    expect(mutedMenu.some((entry) => entry.label === "Resume notifications")).toBe(true)

    controller.setMutedUntil(null)
    expect(created[1]?.tooltips.at(-1)).toBe("HinaCode — All caught up")
    const unmutedMenu = created[1]?.menus.at(-1) as ReadonlyArray<MenuItemConstructorOptions>
    expect(unmutedMenu.some((entry) => entry.label === "Mute notifications for 1 hour")).toBe(true)

    controller.dispose()
    expect(created[1]?.destroyed).toBe(true)
  })

  test("does not create a tray on non-darwin platforms", () => {
    const createTray = vi.fn()
    const setDockMenu = vi.fn()
    const controller = createTrayController({
      actions: makeActions(),
      platform: "linux",
      createTray,
      setDockMenu,
    })

    controller.setEnabled(true)
    controller.sync({ attentionCount: 1, runningCount: 0, items: [makeItem(1, "attention")] })
    expect(createTray).not.toHaveBeenCalled()
    expect(setDockMenu).not.toHaveBeenCalled()
  })
})
