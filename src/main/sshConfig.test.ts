import { lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { firstOfferedKey, pinHostKey, publicKeyOf } from "./sshConfig.ts"

let dir = ""
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kk-ssh-config-"))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe("firstOfferedKey", () => {
  it("follows ssh's order: agent keys named by a file, other agent keys, then files", () => {
    expect(firstOfferedKey(["personal", "work"], ["work"], false)).toBe("work")
    expect(firstOfferedKey(["personal"], ["work"], false)).toBe("personal")
    expect(firstOfferedKey([], ["work"], false)).toBe("work")
  })

  it("leaves out agent keys that IdentitiesOnly keeps ssh from offering", () => {
    expect(firstOfferedKey(["personal"], ["work"], true)).toBe("work")
    expect(firstOfferedKey(["personal"], [], true)).toBeNull()
  })
})

describe("publicKeyOf", () => {
  const config = (identityFiles: ReadonlyArray<string>) => ({
    agent: null,
    identitiesOnly: false,
    identityFiles: identityFiles.map((name) => join(dir, name)),
    knownHosts: "",
  })

  it("sends the key without its comment, and skips missing files and certificates", async () => {
    writeFileSync(join(dir, "id_cert.pub"), "ssh-ed25519-cert-v01@openssh.com AAAAcert dev@example.com\n")
    writeFileSync(join(dir, "id_work.pub"), "ssh-ed25519 AAAAwork dev@example.com\n")
    expect(await publicKeyOf(config(["id_missing", "id_cert", "id_work"]))).toBe("ssh-ed25519 AAAAwork")
  })

  it("never offers a private key", async () => {
    writeFileSync(join(dir, "id_odd.pub"), "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXk\n")
    expect(await publicKeyOf(config(["id_odd"]))).toBeNull()
  })
})

describe("pinHostKey", () => {
  const endpoint = { user: "user", host: "203.0.113.7", port: 19067 }

  it("adds one entry behind a symlink and leaves the others alone", async () => {
    const link = join(dir, "known_hosts")
    writeFileSync(join(dir, "managed"), "example.com ssh-ed25519 AAAAother\n[203.0.113.7]:19067 ssh-ed25519 AAAAold")
    symlinkSync(join(dir, "managed"), link)
    await pinHostKey(link, endpoint, "ssh-ed25519 AAAAnew")
    await pinHostKey(link, endpoint, "ssh-ed25519 AAAAnew")
    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    expect(readFileSync(join(dir, "managed"), "utf8")).toBe(
      "example.com ssh-ed25519 AAAAother\n[203.0.113.7]:19067 ssh-ed25519 AAAAold\n[203.0.113.7]:19067 ssh-ed25519 AAAAnew\n",
    )
  })

  it("keeps both entries when two sandboxes open at once", async () => {
    const file = join(dir, "known_hosts")
    await Promise.all([
      pinHostKey(file, endpoint, "ssh-ed25519 AAAAone"),
      pinHostKey(file, { ...endpoint, port: 22 }, "ssh-ed25519 AAAAtwo"),
    ])
    expect(readFileSync(file, "utf8").trim().split("\n").toSorted()).toStrictEqual([
      "203.0.113.7 ssh-ed25519 AAAAtwo",
      "[203.0.113.7]:19067 ssh-ed25519 AAAAone",
    ])
  })
})
