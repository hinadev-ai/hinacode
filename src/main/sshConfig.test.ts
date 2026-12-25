import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { pinHostKey, publicKeyOf } from "./sshConfig.ts"

let dir = ""
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kk-ssh-config-"))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const newKey = (name: string) => {
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", name, "-f", join(dir, name)])
  return readFileSync(join(dir, `${name}.pub`), "utf8").trim()
}

describe("publicKeyOf", () => {
  it("takes the first identity file that has a public key", async () => {
    const key = newKey("id_work")
    const identityFiles = [join(dir, "id_missing"), join(dir, "id_work")]
    expect(await publicKeyOf({ agent: null, identityFiles, knownHosts: "" })).toBe(key)
  })

  it("never offers a private key", async () => {
    newKey("id_work")
    writeFileSync(join(dir, "id_odd.pub"), readFileSync(join(dir, "id_work")))
    expect(await publicKeyOf({ agent: null, identityFiles: [join(dir, "id_odd")], knownHosts: "" })).toBeNull()
  })
})

describe("pinHostKey", () => {
  const config = () => ({ agent: null, identityFiles: [], knownHosts: join(dir, "known_hosts") })
  const typeAndKey = (key: string) => key.split(" ").slice(0, 2).join(" ")

  it("replaces the key a recycled port had and keeps every other host", async () => {
    const [old, next, other] = [newKey("old"), newKey("next"), newKey("other")].map(typeAndKey) as [
      string,
      string,
      string,
    ]
    writeFileSync(join(dir, "known_hosts"), `example.com ${other}\n[203.0.113.7]:19067 ${old}`)
    const endpoint = { host: "203.0.113.7", port: 19067, hostKey: next }
    await pinHostKey(config(), endpoint)
    await pinHostKey(config(), endpoint)
    expect(readFileSync(join(dir, "known_hosts"), "utf8").trim().split("\n")).toStrictEqual([
      `example.com ${other}`,
      `[203.0.113.7]:19067 ${next}`,
    ])
  })

  it("creates the file when there is none", async () => {
    const hostKey = typeAndKey(newKey("next"))
    await pinHostKey(config(), { host: "203.0.113.7", port: 22, hostKey })
    expect(readFileSync(join(dir, "known_hosts"), "utf8")).toBe(`203.0.113.7 ${hostKey}\n`)
  })
})
