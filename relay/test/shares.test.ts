import { env } from "cloudflare:workers"
import { beforeEach, describe, expect, it } from "vitest"
import { makeApp } from "../src/app"
import { FakeCloudflare } from "./fake-cloudflare"

const SESSIONS: Record<string, string> = { "alice-session": "user_alice", "bob-session": "user_bob" }

let clock: number
let app: ReturnType<typeof makeApp>

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM share").run()
  clock = Date.UTC(2026, 11, 19)
  app = makeApp({
    verifySession: async (request) =>
      SESSIONS[request.headers.get("Authorization")?.replace("Bearer ", "") ?? ""] ?? null,
    accountProfile: async () => ({ name: null, email: null, imageUrl: null }),
    cloudflare: new FakeCloudflare().fetch,
    now: () => clock,
    random: (bytes) => crypto.getRandomValues(new Uint8Array(bytes)),
  })
})

const call = (method: string, path: string, options: { bearer?: string; body?: unknown } = {}) =>
  app.request(
    `https://relay.test${path}`,
    {
      method,
      headers: {
        ...(options.bearer && { Authorization: `Bearer ${options.bearer}` }),
        ...(options.body !== undefined && { "Content-Type": "application/json" }),
      },
      ...(options.body !== undefined && { body: JSON.stringify(options.body) }),
    },
    env,
  )

interface ShareLink {
  url: string
  updatedAt: string
}

const file = (path: string, type: string, text: string) => ({ path, type, base64: btoa(text) })

const snapshot = (page: string, files = [file("assets/my style.css", "text/css", "p { color: red }")]) => ({
  title: "Report",
  entry: "index.html",
  files: [file("index.html", "text/html", page), ...files],
})

const share = async (artifactId: string, body: unknown, session = "alice-session") => {
  const response = await call("PUT", `/v1/shares/${artifactId}`, { bearer: session, body })
  expect(response.status).toBe(200)
  return (await response.json()) as ShareLink
}

const view = (url: string) => app.request(url, {}, env)

const text = async (url: string) => {
  const response = await view(url)
  expect(response.status).toBe(200)
  return response.text()
}

describe("shares", () => {
  it("serves the entry and its assets at a public link, sandboxed and unindexed", async () => {
    const link = await share("art-1", snapshot("<p>v1</p>"))
    expect(link.url).toMatch(/^https:\/\/share\.test\/s\/[A-Za-z0-9_-]{22}\/$/)
    expect(link.updatedAt).toBe(new Date(clock).toISOString())
    expect(await (await call("GET", "/v1/shares/art-1", { bearer: "alice-session" })).json()).toEqual(link)

    const page = await view(link.url)
    expect(page.status).toBe(200)
    expect(await page.text()).toBe("<p>v1</p>")
    expect(page.headers.get("content-type")).toBe("text/html")
    expect(page.headers.get("content-security-policy")).toBe("sandbox allow-scripts")
    expect(page.headers.get("x-robots-tag")).toBe("noindex, nofollow")
    expect(page.headers.get("x-content-type-options")).toBe("nosniff")
    expect(page.headers.get("referrer-policy")).toBe("no-referrer")
    expect(page.headers.get("cache-control")).toBe("no-cache")

    const asset = await view(new URL("assets/my%20style.css", link.url).href)
    expect(await asset.text()).toBe("p { color: red }")
    expect(asset.headers.get("content-type")).toBe("text/css")
    expect((await view(new URL("assets/missing.css", link.url).href)).status).toBe(404)
  })

  it("redirects the bare link to its directory so relative assets resolve", async () => {
    const link = await share("art-1", snapshot("<p>v1</p>"))
    const bare = await view(link.url.slice(0, -1))
    expect(bare.status).toBe(308)
    expect(new URL(bare.headers.get("location") ?? "", link.url).href).toBe(link.url)
  })

  it("replaces the content at the same link", async () => {
    const first = await share("art-1", snapshot("<p>v1</p>"))
    clock += 60_000
    const second = await share("art-1", snapshot("<p>v2</p>", [file("app.js", "text/javascript", "run()")]))

    expect(second.url).toBe(first.url)
    expect(second.updatedAt).toBe(new Date(clock).toISOString())
    expect(await text(second.url)).toBe("<p>v2</p>")
    expect(await text(new URL("app.js", second.url).href)).toBe("run()")
    expect((await view(new URL("assets/my%20style.css", second.url).href)).status).toBe(404)
  })

  it("revokes the link, and sharing again makes a new one", async () => {
    const first = await share("art-1", snapshot("<p>v1</p>"))
    const revoke = () => call("DELETE", "/v1/shares/art-1", { bearer: "alice-session" })

    expect((await revoke()).status).toBe(204)
    expect((await view(first.url)).status).toBe(404)
    expect((await view(new URL("assets/my%20style.css", first.url).href)).status).toBe(404)
    expect((await call("GET", "/v1/shares/art-1", { bearer: "alice-session" })).status).toBe(404)
    expect((await revoke()).status).toBe(204)

    const second = await share("art-1", snapshot("<p>again</p>"))
    expect(second.url).not.toBe(first.url)
    expect(await text(second.url)).toBe("<p>again</p>")
    expect((await view(first.url)).status).toBe(404)
  })

  it("keeps each account's shares apart", async () => {
    const alice = await share("art-1", snapshot("<p>alice</p>"))

    expect((await call("GET", "/v1/shares/art-1", { bearer: "bob-session" })).status).toBe(404)
    expect((await call("DELETE", "/v1/shares/art-1", { bearer: "bob-session" })).status).toBe(204)
    const bob = await share("art-1", snapshot("<p>bob</p>"), "bob-session")

    expect(bob.url).not.toBe(alice.url)
    expect(await text(alice.url)).toBe("<p>alice</p>")
    expect(await text(bob.url)).toBe("<p>bob</p>")
  })

  it.each([
    ["a parent segment", "../x"],
    ["an absolute path", "/x"],
    ["a backslash", "a\\x"],
  ])("refuses a file path with %s", async (_, path) => {
    const body = snapshot("<p>v1</p>", [file(path, "text/plain", "x")])
    const response = await call("PUT", "/v1/shares/art-1", { bearer: "alice-session", body })
    expect(response.status).toBe(400)
    expect(await response.json()).toHaveProperty("error")
  })

  it("refuses an entry that is not one of the files", async () => {
    const body = { ...snapshot("<p>v1</p>"), entry: "missing.html" }
    expect((await call("PUT", "/v1/shares/art-1", { bearer: "alice-session", body })).status).toBe(400)
  })

  it("keeps shared pages and the relay on separate hosts", async () => {
    const link = await share("art-1", snapshot("<p>v1</p>"))
    expect((await call("GET", new URL(link.url).pathname)).status).toBe(404)
    expect((await view(new URL("/sign-in", link.url).href)).status).toBe(404)
    expect((await view(new URL("/v1/shares/art-1", link.url).href)).status).toBe(404)
  })

  it("requires sign-in to read, share or revoke", async () => {
    expect((await call("GET", "/v1/shares/art-1")).status).toBe(401)
    expect((await call("PUT", "/v1/shares/art-1", { body: snapshot("<p>v1</p>") })).status).toBe(401)
    expect((await call("DELETE", "/v1/shares/art-1")).status).toBe(401)
  })
})
