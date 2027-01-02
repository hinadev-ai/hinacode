import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import { RpcMethods } from "./contract.ts"
import {
  chatFolder,
  defaultSettings,
  enabledProviders,
  isCronExpression,
  Settings,
  startingProvider,
  workspaceStatus,
} from "./domain.ts"

describe("older cloud responses", () => {
  it("keeps a cloud from before the VM provider choice on sbx, while new installs start on boat", () => {
    const { tinyVmProvider: _tinyVmProvider, ...beforeTheChoice } = defaultSettings.experimental
    const settings = Schema.decodeUnknownSync(Settings)({ ...defaultSettings, experimental: beforeTheChoice })
    expect(settings.experimental.tinyVmProvider).toBe("sbx")
    expect(defaultSettings.experimental.tinyVmProvider).toBe("boat")
  })
})

describe("chatFolder", () => {
  it("joins with the separator of the machine the chats root is on", () => {
    expect(chatFolder("/home/k/.config/kkcode/chats", "t1")).toBe("/home/k/.config/kkcode/chats/t1")
    expect(chatFolder("C:\\Users\\k\\AppData\\Roaming\\kkcode\\chats\\", "t1")).toBe(
      "C:\\Users\\k\\AppData\\Roaming\\kkcode\\chats\\t1",
    )
  })
})

describe("workspaceStatus", () => {
  it("is missing when a ready worktree's folder is gone", () => {
    expect(workspaceStatus("ready", "missing")).toBe("missing")
  })

  it("keeps the worktree status while the folder is there or unknown", () => {
    expect(workspaceStatus("ready", "clean")).toBe("ready")
    expect(workspaceStatus("ready", null)).toBe("ready")
    expect(workspaceStatus("removed", "missing")).toBe("removed")
  })
})

describe("listener settings", () => {
  const setSettings = Schema.decodeUnknownSync(RpcMethods["settings.set"].request)

  it("refuse an address that binds every interface", () => {
    for (const bindHost of ["0.0.0.0", "::"]) {
      expect(() => setSettings({ remote: { enabled: true, bindHost, port: 48081 } })).toThrow()
      expect(() => setSettings({ routines: { bindHost, port: 48080 } })).toThrow()
    }
  })
})

describe("enabledProviders", () => {
  const installed = {
    claude: false,
    codex: true,
    muse: false,
    opencode: true,
    magpie: false,
    pi: false,
    antigravity: false,
    sakana: false,
    grok: false,
  }

  it("leaves out an agent whose CLI is missing, whatever its switch says", () => {
    expect(enabledProviders(defaultSettings, installed)).toStrictEqual(["codex", "opencode"])
  })

  it("keeps every switched-on agent while the machine has not answered yet", () => {
    expect(enabledProviders(defaultSettings)).toStrictEqual([
      "claude",
      "codex",
      "muse",
      "opencode",
      "magpie",
      "pi",
      "antigravity",
      "sakana",
      "grok",
    ])
  })

  it("starts new threads on the first installed agent when the default one is missing", () => {
    expect(startingProvider(defaultSettings, installed)).toBe("codex")
  })
})

describe("isCronExpression", () => {
  it("accepts a schedule that runs and rejects one that never does", () => {
    expect(isCronExpression("0 9 * * 1-5", "Asia/Tokyo")).toBe(true)
    expect(isCronExpression("0 9 30 2 *", "UTC")).toBe(false)
    expect(isCronExpression("0 9 * * *", "Not/AZone")).toBe(false)
    expect(isCronExpression("nope", "UTC")).toBe(false)
  })
})
