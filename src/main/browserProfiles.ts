import { execFile } from "node:child_process"
import { createDecipheriv, createHash, pbkdf2Sync } from "node:crypto"
import { existsSync } from "node:fs"
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { basename, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { promisify } from "node:util"
import { Option, Schema } from "effect"
import type { BrowserProfile, InstalledBrowser } from "../shared/browser.ts"

interface ChromiumBrowser {
  readonly folder: ReadonlyArray<string>
  readonly keychainService: string
  readonly keychainAccount: string
}

const BROWSERS: Record<InstalledBrowser, ChromiumBrowser> = {
  chrome: { folder: ["Google", "Chrome"], keychainService: "Chrome Safe Storage", keychainAccount: "Chrome" },
  arc: { folder: ["Arc", "User Data"], keychainService: "Arc Safe Storage", keychainAccount: "Arc" },
  brave: {
    folder: ["BraveSoftware", "Brave-Browser"],
    keychainService: "Brave Safe Storage",
    keychainAccount: "Brave",
  },
  edge: {
    folder: ["Microsoft Edge"],
    keychainService: "Microsoft Edge Safe Storage",
    keychainAccount: "Microsoft Edge",
  },
  vivaldi: { folder: ["Vivaldi"], keychainService: "Vivaldi Safe Storage", keychainAccount: "Vivaldi" },
  chromium: { folder: ["Chromium"], keychainService: "Chromium Safe Storage", keychainAccount: "Chromium" },
}

export const APPLICATION_SUPPORT = join(homedir(), "Library", "Application Support")

const LocalState = Schema.Struct({
  profile: Schema.Struct({ info_cache: Schema.Record(Schema.String, Schema.Struct({ name: Schema.String })) }),
})
const decodeLocalState = Schema.decodeUnknownOption(Schema.fromJsonString(LocalState))

const isProfileDirectory = (directory: string) =>
  directory !== "" && directory !== "." && directory !== ".." && basename(directory) === directory

const cookieFile = (support: string, browser: InstalledBrowser, directory: string): string | null => {
  const profile = join(support, ...BROWSERS[browser].folder, directory)
  return [join(profile, "Network", "Cookies"), join(profile, "Cookies")].find(existsSync) ?? null
}

const profilesOf = async (support: string, browser: InstalledBrowser): Promise<ReadonlyArray<BrowserProfile>> => {
  const localState = await readFile(join(support, ...BROWSERS[browser].folder, "Local State"), "utf8").catch(() => "")
  const cache = Option.match(decodeLocalState(localState), {
    onNone: () => ({}),
    onSome: (state) => state.profile.info_cache,
  })
  return Object.entries(cache)
    .filter(([directory]) => isProfileDirectory(directory) && cookieFile(support, browser, directory) !== null)
    .map(([directory, { name }]) => ({ browser, directory, name }))
}

export const listProfiles = async (support: string): Promise<ReadonlyArray<BrowserProfile>> => {
  const browsers = Object.keys(BROWSERS) as ReadonlyArray<InstalledBrowser>
  return (await Promise.all(browsers.map((browser) => profilesOf(support, browser)))).flat()
}

const WINDOWS_EPOCH_OFFSET = 11_644_473_600
const HOST_DIGEST_FROM_VERSION = 24
const SAME_SITE: Record<number, Electron.CookiesSetDetails["sameSite"]> = {
  0: "no_restriction",
  1: "lax",
  2: "strict",
}

interface CookieRow {
  readonly host_key: string
  readonly top_frame_site_key: string
  readonly name: string
  readonly value: string
  readonly encrypted_value: Uint8Array
  readonly path: string
  readonly expires_seconds: number
  readonly is_secure: number
  readonly is_httponly: number
  readonly samesite: number
}

const decryptValue = (row: CookieRow, key: Buffer, hostDigest: boolean): string | null => {
  const encrypted = Buffer.from(row.encrypted_value)
  if (encrypted.length === 0) return row.value
  if (encrypted.subarray(0, 3).toString() !== "v10") return null
  try {
    const decipher = createDecipheriv("aes-128-cbc", key, Buffer.alloc(16, 0x20))
    const plain = Buffer.concat([decipher.update(encrypted.subarray(3)), decipher.final()])
    if (!hostDigest) return plain.toString("utf8")
    const digest = createHash("sha256").update(row.host_key).digest()
    return plain.subarray(0, 32).equals(digest) ? plain.subarray(32).toString("utf8") : null
  } catch {
    return null
  }
}

const toCookie = (row: CookieRow, value: string): Electron.CookiesSetDetails => {
  const host = row.host_key.replace(/^\./, "")
  const secure = row.is_secure === 1
  return {
    url: `${secure ? "https" : "http"}://${host.includes(":") ? `[${host}]` : host}${row.path}`,
    ...(row.host_key.startsWith(".") && { domain: row.host_key }),
    name: row.name,
    value,
    path: row.path,
    secure,
    httpOnly: row.is_httponly === 1,
    sameSite: SAME_SITE[row.samesite] ?? "unspecified",
    ...(row.expires_seconds > 0 && { expirationDate: row.expires_seconds - WINDOWS_EPOCH_OFFSET }),
  }
}

export interface CookieJar {
  readonly cookies: ReadonlyArray<Electron.CookiesSetDetails>
  readonly skipped: number
}

const readJar = (database: string, password: string): CookieJar => {
  const db = new DatabaseSync(database)
  try {
    const hasCookies = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cookies'").get()
    if (hasCookies === undefined) return { cookies: [], skipped: 0 }
    const version = Number(db.prepare("SELECT value FROM meta WHERE key = 'version'").get()?.["value"] ?? 0)
    const key = pbkdf2Sync(password, "saltysalt", 1003, 16, "sha1")
    const rows = db
      .prepare(
        `SELECT host_key, top_frame_site_key, name, value, encrypted_value, path,
          expires_utc / 1000000 AS expires_seconds, is_secure, is_httponly, samesite FROM cookies`,
      )
      .all() as unknown as ReadonlyArray<CookieRow>
    const cookies: Array<Electron.CookiesSetDetails> = []
    let skipped = 0
    for (const row of rows) {
      const value = row.top_frame_site_key === "" ? decryptValue(row, key, version >= HOST_DIGEST_FROM_VERSION) : null
      if (value === null) skipped++
      else cookies.push(toCookie(row, value))
    }
    return { cookies, skipped }
  } finally {
    db.close()
  }
}

const readUnlockedCopy = async <A>(source: string, read: (copy: string) => A): Promise<A> => {
  const scratch = await mkdtemp(join(tmpdir(), "hinacode-cookies-"))
  try {
    const copy = join(scratch, basename(source))
    await copyFile(source, copy)
    await copyFile(`${source}-journal`, `${copy}-journal`).catch(() => {})
    return read(copy)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

export const readCookies = async (
  support: string,
  profile: Pick<BrowserProfile, "browser" | "directory">,
  password: string,
): Promise<CookieJar> => {
  const source = isProfileDirectory(profile.directory) ? cookieFile(support, profile.browser, profile.directory) : null
  if (source === null) throw new Error(`No cookies found for ${profile.browser} profile ${profile.directory}`)
  return readUnlockedCopy(source, (copy) => readJar(copy, password))
}

const KEYCHAIN_DENIED = new Set([51, 128])
const KEYCHAIN_MISSING = 44

const keychainPassword = async ({ keychainService, keychainAccount }: ChromiumBrowser): Promise<string> => {
  try {
    const { stdout } = await promisify(execFile)("security", [
      "find-generic-password",
      "-w",
      "-s",
      keychainService,
      "-a",
      keychainAccount,
    ])
    return stdout.trim()
  } catch (cause) {
    const code = (cause as { code?: unknown }).code
    if (typeof code === "number" && KEYCHAIN_DENIED.has(code)) throw new Error("Keychain access was denied", { cause })
    if (code === KEYCHAIN_MISSING) throw new Error(`Keychain has no "${keychainService}" item`, { cause })
    throw cause
  }
}

export const importProfile = async (
  target: Electron.Session,
  profile: Pick<BrowserProfile, "browser" | "directory">,
): Promise<number> => {
  const password = await keychainPassword(BROWSERS[profile.browser])
  const { cookies, skipped } = await readCookies(APPLICATION_SUPPORT, profile, password)
  if (cookies.length === 0 && skipped > 0) throw new Error(`Could not decrypt the ${skipped} cookies in this profile`)
  const results = await Promise.allSettled(cookies.map((cookie) => target.cookies.set(cookie)))
  await target.cookies.flushStore()
  return results.filter((result) => result.status === "fulfilled").length
}
