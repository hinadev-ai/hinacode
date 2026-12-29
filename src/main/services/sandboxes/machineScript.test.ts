import { describe, expect, it } from "vitest"
import { machineName } from "../../remote/access.ts"
import { DEFAULT_RELAY_SERVICE_URL } from "../../remote/relay.ts"
import { machineScript } from "./machineScript.ts"

describe("machineScript", () => {
  it("marks the machine as a cloud sandbox, whichever provider runs it", () => {
    for (const serveHost of [null, "127.0.0.1"]) {
      const script = machineScript({ devPackage: false, ownState: true, serveHost, relay: { mode: "off" } })
      expect(script).toContain("Environment=HINACODE_SANDBOX=1\n")
    }
  })

  it("omits --relay when relay is off", () => {
    const script = machineScript({ devPackage: false, ownState: false, serveHost: "127.0.0.1", relay: { mode: "off" } })
    expect(script).toContain('ExecStart=/bin/bash -lc "exec hinacode serve --host 127.0.0.1 --port 48081"')
    expect(script).not.toContain("--relay")
    expect(script).not.toContain("HINACODE_RELAY_URL")
  })

  it("passes --relay without HINACODE_RELAY_URL for the default relay", () => {
    const script = machineScript({
      devPackage: false,
      ownState: false,
      serveHost: "127.0.0.1",
      relay: { mode: "relay", serviceUrl: DEFAULT_RELAY_SERVICE_URL },
    })
    expect(script).toContain('ExecStart=/bin/bash -lc "exec hinacode serve --host 127.0.0.1 --port 48081 --relay"')
    expect(script).not.toContain("HINACODE_RELAY_URL")
  })

  it("passes HINACODE_RELAY_URL for a non-default relay service", () => {
    const script = machineScript({
      devPackage: false,
      ownState: false,
      serveHost: "127.0.0.1",
      relay: { mode: "relay", serviceUrl: "https://relay.example.com" },
    })
    expect(script).toContain('Environment="HINACODE_RELAY_URL=https://relay.example.com"')
    expect(script).toContain("hinacode serve --host 127.0.0.1 --port 48081 --relay")
  })

  it("sanitizes and escapes HINACODE_MACHINE_NAME for systemd", () => {
    const script = machineScript({
      devPackage: false,
      ownState: false,
      serveHost: "127.0.0.1",
      relay: { mode: "off" },
      machineName: 'box "a"\\b 100%\nExecStart=evil',
    })
    expect(script).toContain('Environment="HINACODE_MACHINE_NAME=box \\"a\\"\\\\b 100%%ExecStart=evil"')
  })

  it("restarts the systemd unit only when its contents change or a dev package is installed", () => {
    const script = machineScript({
      devPackage: false,
      ownState: false,
      serveHost: "127.0.0.1",
      relay: { mode: "relay" },
    })
    expect(script).toContain("if ! sudo cmp -s")
    expect(script).toContain("sudo install -m 644")
    expect(script).toContain("restart=1")
  })
})

describe("machineName", () => {
  it("uses HINACODE_MACHINE_NAME when present and falls back otherwise", () => {
    expect(machineName({}, "fallback-host")).toBe("fallback-host")
    expect(machineName({ HINACODE_MACHINE_NAME: "   \n " }, "fallback-host")).toBe("fallback-host")
    expect(machineName({ HINACODE_MACHINE_NAME: "  my-sandbox  " }, "fallback-host")).toBe("my-sandbox")
    expect(machineName({ HINACODE_MACHINE_NAME: "a".repeat(80) }, "fallback-host")).toHaveLength(64)
  })
})
