import { createCipheriv, createHash, pbkdf2Sync } from "node:crypto"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { describe, expect, it } from "vitest"
import { listProfiles, readCookies } from "./browserProfiles.ts"

const PASSWORD = "keychain-secret"
const WINDOWS_EPOCH_OFFSET = 11_644_473_600

const encrypt = (host: string, value: string) => {
  const key = pbkdf2Sync(PASSWORD, "saltysalt", 1003, 16, "sha1")
  const cipher = createCipheriv("aes-128-cbc", key, Buffer.alloc(16, 0x20))
  const plain = Buffer.concat([createHash("sha256").update(host).digest(), Buffer.from(value)])
  return Buffer.concat([Buffer.from("v10"), cipher.update(plain), cipher.final()])
}

interface Row {
  host: string
  name: string
  value?: string
  encrypted?: string
  path?: string
  expiresSeconds?: number
  secure?: boolean
  httpOnly?: boolean
  sameSite?: number
  partition?: string
}

const seedChrome = (support: string, profiles: Record<string, { name: string; rows: ReadonlyArray<Row> }>) => {
  const root = join(support, "Google", "Chrome")
  mkdirSync(root, { recursive: true })
  const infoCache = Object.fromEntries(Object.entries(profiles).map(([dir, { name }]) => [dir, { name }]))
  writeFileSync(join(root, "Local State"), JSON.stringify({ profile: { info_cache: infoCache } }))
  for (const [dir, { rows }] of Object.entries(profiles)) {
    if (dir.includes("..")) continue
    mkdirSync(join(root, dir, "Network"), { recursive: true })
    const db = new DatabaseSync(join(root, dir, "Network", "Cookies"))
    db.exec(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
      INSERT INTO meta VALUES ('version', '24');
      CREATE TABLE cookies (
        host_key TEXT, top_frame_site_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT,
        expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, samesite INTEGER
      );
    `)
    const insert = db.prepare("INSERT INTO cookies VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    for (const row of rows) {
      insert.run(
        row.host,
        row.partition ?? "",
        row.name,
        row.value ?? "",
        row.encrypted === undefined ? Buffer.alloc(0) : encrypt(row.host, row.encrypted),
        row.path ?? "/",
        row.expiresSeconds === undefined ? 0 : BigInt(row.expiresSeconds + WINDOWS_EPOCH_OFFSET) * 1_000_000n,
        row.secure ? 1 : 0,
        row.httpOnly ? 1 : 0,
        row.sameSite ?? -1,
      )
    }
    db.close()
  }
}

describe("browser profile import", () => {
  it("lists the profiles each installed browser names in its Local State", async () => {
    const support = mkdtempSync(join(tmpdir(), "hinacode-profiles-"))
    seedChrome(support, {
      Default: { name: "Personal", rows: [] },
      "Profile 2": { name: "Work", rows: [] },
      "../escape": { name: "Outside", rows: [] },
    })

    expect(await listProfiles(support)).toEqual([
      { browser: "chrome", directory: "Default", name: "Personal" },
      { browser: "chrome", directory: "Profile 2", name: "Work" },
    ])
  })

  it("decrypts a profile's cookies into the shape Electron sets", async () => {
    const support = mkdtempSync(join(tmpdir(), "hinacode-profiles-"))
    seedChrome(support, {
      Default: {
        name: "Personal",
        rows: [
          {
            host: ".github.com",
            name: "logged_in",
            encrypted: "yes",
            expiresSeconds: 1_900_000_000,
            secure: true,
            sameSite: 1,
          },
          {
            host: "github.com",
            name: "__Host-user_session",
            encrypted: "s3cret",
            secure: true,
            httpOnly: true,
            sameSite: 2,
          },
          { host: "localhost", name: "plain", value: "kept", path: "/app" },
          { host: "embed.example", name: "chips", encrypted: "x", secure: true, partition: "https://top.example" },
        ],
      },
    })

    const jar = await readCookies(support, { browser: "chrome", directory: "Default" }, PASSWORD)

    expect(jar.skipped).toBe(1)
    expect(jar.cookies).toEqual([
      {
        url: "https://github.com/",
        domain: ".github.com",
        name: "logged_in",
        value: "yes",
        path: "/",
        secure: true,
        httpOnly: false,
        sameSite: "lax",
        expirationDate: 1_900_000_000,
      },
      {
        url: "https://github.com/",
        name: "__Host-user_session",
        value: "s3cret",
        path: "/",
        secure: true,
        httpOnly: true,
        sameSite: "strict",
      },
      {
        url: "http://localhost/app",
        name: "plain",
        value: "kept",
        path: "/app",
        secure: false,
        httpOnly: false,
        sameSite: "unspecified",
      },
    ])
  })

  it("refuses a profile its browser does not list", async () => {
    const support = mkdtempSync(join(tmpdir(), "hinacode-profiles-"))
    seedChrome(support, { Default: { name: "Personal", rows: [] } })

    await expect(readCookies(support, { browser: "chrome", directory: "../../etc" }, PASSWORD)).rejects.toThrow()
  })
})
