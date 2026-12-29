import { type AddressInfo, createServer, type Server } from "node:net"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { firstAnswering, isSafeUser, isUsableSandboxSsh, sshCandidates } from "./ssh.ts"

describe("sshCandidates", () => {
  const onTailnet = new Set(["127.0.0.1", "192.168.1.9", "100.64.0.9"])

  it("tries the address the live link reached, then the Tailscale address", () => {
    expect(sshCandidates({ direct: "192.168.1.6", tailscale: "100.64.0.2" }, onTailnet)).toStrictEqual([
      "192.168.1.6",
      "100.64.0.2",
    ])
    expect(sshCandidates({ direct: "100.64.0.2", tailscale: "100.64.0.2" }, onTailnet)).toStrictEqual(["100.64.0.2"])
  })

  it("has nowhere to go when only the relay reaches the machine", () => {
    expect(sshCandidates({ direct: null, tailscale: null }, onTailnet)).toStrictEqual([])
  })

  it("skips Tailscale when this machine is not on it", () => {
    expect(sshCandidates({ direct: null, tailscale: "100.64.0.2" }, new Set(["127.0.0.1"]))).toStrictEqual([])
  })

  it("never points at this machine, which a forwarded port would", () => {
    expect(sshCandidates({ direct: "127.0.0.1", tailscale: "100.64.0.9" }, onTailnet)).toStrictEqual([])
  })

  it.each(["prod-db", "192.168.1.6", "-oProxyCommand=x", "100.64.evil.example"])(
    "refuses %s as the Tailscale address a cloud names",
    (tailscale) => {
      expect(sshCandidates({ direct: null, tailscale }, onTailnet)).toStrictEqual([])
    },
  )
})

describe("isSafeUser", () => {
  it("refuses a user that ssh would read as an option or a second host", () => {
    expect(["dev", "first.last", "_svc-1"].every(isSafeUser)).toBe(true)
    expect(["", "-oProxyCommand=x", "dev@other", "dev user"].some(isSafeUser)).toBe(false)
  })
})

describe("isUsableSandboxSsh", () => {
  const ssh = { user: "user", host: "203.0.113.7", port: 19067, hostKey: "ssh-ed25519 AAAA" }

  it("takes a public endpoint", () => {
    expect(isUsableSandboxSsh(ssh)).toBe(true)
  })

  it.each([
    { user: "-oProxyCommand=x" },
    { host: "fdb0::43" },
    { host: "example.com" },
    { host: "127.0.0.1" },
    { host: "192.168.1.6" },
    { port: 0 },
    { port: Number.NaN },
    { hostKey: "ssh-ed25519 AAAA\nexample.com ssh-ed25519 AAAA" },
  ])("refuses %o", (part) => {
    expect(isUsableSandboxSsh({ ...ssh, ...part })).toBe(false)
  })
})

describe("firstAnswering", () => {
  let server: Server
  let port = 0

  beforeAll(async () => {
    server = createServer((socket) => socket.end())
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    port = (server.address() as AddressInfo).port
  })
  afterAll(() => new Promise((resolve) => server.close(resolve)))

  it("skips hosts that refuse and takes the first that answers", async () => {
    expect(await firstAnswering(["::1", "127.0.0.1"], port)).toBe("127.0.0.1")
  })

  it("finds nothing when no host answers", async () => {
    expect(await firstAnswering(["::1"], port)).toBeUndefined()
  })
})
