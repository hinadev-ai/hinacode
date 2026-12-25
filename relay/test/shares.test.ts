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

const utf8File = (path: string, page: string) => ({
  path,
  type: "text/html; charset=utf-8",
  base64: btoa(Array.from(new TextEncoder().encode(page), (byte) => String.fromCharCode(byte)).join("")),
})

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

const view = (url: string, headers: Record<string, string> = {}) => app.request(url, { headers }, env)

const jpeg = (body: string) => btoa(`\xff\xd8\xff${body}`)

const STATIC_COVER = "https://hinacode.app/og.png"

const metaTags = async (url: string) => {
  const tags: Array<[string, string]> = []
  await new HTMLRewriter()
    .on("meta", {
      element(element) {
        const name = element.getAttribute("property") ?? element.getAttribute("name")
        if (name !== null) tags.push([name, element.getAttribute("content") ?? ""])
      },
    })
    .transform(await view(url))
    .arrayBuffer()
  expect(new Set(tags.map(([name]) => name)).size).toBe(tags.length)
  return Object.fromEntries(tags)
}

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
    expect(await page.text()).toMatch(/<p>v1<\/p>$/)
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
    expect(await text(second.url)).toContain("<p>v2</p>")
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
    expect(await text(second.url)).toContain("<p>again</p>")
    expect((await view(first.url)).status).toBe(404)
  })

  it("keeps each account's shares apart", async () => {
    const alice = await share("art-1", snapshot("<p>alice</p>"))

    expect((await call("GET", "/v1/shares/art-1", { bearer: "bob-session" })).status).toBe(404)
    expect((await call("DELETE", "/v1/shares/art-1", { bearer: "bob-session" })).status).toBe(204)
    const bob = await share("art-1", snapshot("<p>bob</p>"), "bob-session")

    expect(bob.url).not.toBe(alice.url)
    expect(await text(alice.url)).toContain("<p>alice</p>")
    expect(await text(bob.url)).toContain("<p>bob</p>")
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

describe("link previews", () => {
  it("puts the title, description and cover in the page a crawler reads", async () => {
    const page =
      '<!doctype html><html><head><meta name="description" content="Q3 &amp; Q4"></head><body>hi</body></html>'
    const link = await share("art-1", { ...snapshot(page), cover: jpeg("one") })
    const tags = await metaTags(link.url)
    const cover = tags["og:image"] ?? ""

    expect(cover.startsWith(`${link.url}cover-`)).toBe(true)
    expect(tags).toEqual({
      description: "Q3 &amp; Q4",
      "og:title": "Report",
      "og:description": "Q3 &amp; Q4",
      "og:type": "website",
      "og:url": link.url,
      "og:site_name": "HinaCode",
      "og:image": cover,
      "og:image:width": "1200",
      "og:image:height": "630",
      "og:image:alt": "Report",
      "twitter:card": "summary_large_image",
      "twitter:title": "Report",
      "twitter:description": "Q3 &amp; Q4",
      "twitter:image": cover,
      "twitter:image:alt": "Report",
    })
    expect(await text(link.url)).toMatch(/^<!doctype html><html><head><meta property="og:title"/)

    const image = await view(cover)
    expect(image.status).toBe(200)
    expect(image.headers.get("content-type")).toBe("image/jpeg")
    expect(image.headers.get("x-content-type-options")).toBe("nosniff")
    expect(image.headers.get("content-security-policy")).toBe("sandbox allow-scripts")
    expect(btoa(String.fromCharCode(...new Uint8Array(await image.arrayBuffer())))).toBe(jpeg("one"))
  })

  it("moves the cover to a new URL on update and removes it when sharing stops", async () => {
    const page = snapshot("<p>same</p>")
    const link = await share("art-1", { ...page, cover: jpeg("one") })
    const first = (await metaTags(link.url))["og:image"] ?? ""
    const etag = (await view(link.url)).headers.get("etag") ?? ""
    expect((await view(link.url, { "If-None-Match": `W/${etag}` })).status).toBe(304)

    await share("art-1", { ...page, cover: jpeg("two") })
    const second = (await metaTags(link.url))["og:image"] ?? ""
    expect(second).not.toBe(first)
    expect((await view(link.url, { "If-None-Match": etag })).status).toBe(200)
    expect((await view(first)).status).toBe(404)
    expect((await view(second)).status).toBe(200)

    await call("DELETE", "/v1/shares/art-1", { bearer: "alice-session" })
    expect((await view(second)).status).toBe(404)
    expect((await env.SHARES.list({ prefix: new URL(link.url).pathname.slice(3) })).objects).toEqual([])
  })

  it.each([
    ["no cover, as an older desktop sends", undefined],
    ["a cover that is not a JPEG", btoa("<svg onload=alert(1)>")],
    ["a cover that is not base64", "%%%"],
    ["a cover over 512 KiB", jpeg("x".repeat(512 * 1024))],
  ])("still shares, with the static cover, given %s", async (_, cover) => {
    const link = await share("art-1", { ...snapshot("<p>v1</p>"), ...(cover !== undefined && { cover }) })
    const tags = await metaTags(link.url)
    expect(tags["og:image"]).toBe(STATIC_COVER)
    expect(tags["twitter:image"]).toBe(STATIC_COVER)
    expect(tags["og:description"]).toBe("Shared from HinaCode.")
  })

  it("keeps a hostile title and description inside their attributes", async () => {
    const hostile = `"><script>alert('t')</script>&quot;`
    const page = `<head><meta name="description" content='"><script>alert(1)</script>'></head><p>v1</p>`
    const link = await share("art-1", { ...snapshot(page), title: hostile })
    const scripts: string[] = []
    const response = new HTMLRewriter()
      .on("script", {
        element(element) {
          scripts.push(element.tagName)
        },
      })
      .transform(await view(link.url))
    const served = await response.text()

    expect(scripts).toEqual([])
    expect(served).toContain(
      '<meta property="og:title" content="&quot;&gt;&lt;script&gt;alert(&#39;t&#39;)&lt;/script&gt;&amp;quot;" />',
    )
    expect(served).toContain(
      '<meta property="og:description" content="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;" />',
    )
  })

  it("respects the author's own absolute https image", async () => {
    const page =
      '<head><meta property="og:title" content="Old"><meta property="og:image" content="https://img.test/a.png?a=1&amp;b=2"><meta property="og:image:width" content="800"></head>'
    const link = await share("art-1", { ...snapshot(page), cover: jpeg("one") })
    const tags = await metaTags(link.url)
    expect(tags["og:title"]).toBe("Report")
    expect(tags["og:image"]).toBe("https://img.test/a.png?a=1&amp;b=2")
    expect(tags["og:image:width"]).toBe("800")
    expect(tags["og:image:height"]).toBeUndefined()
    expect(tags["twitter:image"]).toBe("https://img.test/a.png?a=1&amp;b=2")
  })

  it.each(["cover.png", "http://img.test/a.png", "javascript:alert(1)"])(
    "replaces the author's image %s, which crawlers cannot use",
    async (image) => {
      const page = `<head><meta property="og:image" content="${image}"></head>`
      const link = await share("art-1", { ...snapshot(page), cover: jpeg("one") })
      expect((await metaTags(link.url))["og:image"]).toMatch(/^https:\/\/share\.test\/s\/.+\/cover-\d+\.jpg$/)
    },
  )

  it.each(["just text", "<!doctype html><p>v1</p>", "<html><body>v1</body></html>"])(
    "adds the tags to a page without a head: %s",
    async (page) => {
      const link = await share("art-1", snapshot(page))
      expect((await metaTags(link.url))["og:title"]).toBe("Report")
    },
  )

  it.each([
    [
      "in the body",
      "<html><head></head><body><select><option><svg><title>i</title></svg>One</option></select></body></html>",
    ],
    ["without a head", "<!doctype html><select><option><svg><title>i</title></svg>One</option></select>"],
    ["after a comment naming the body", "<!doctype html><!-- <body> --><html><head></head><body>v1</body></html>"],
  ])("serves markup the rewriter refuses, unchanged apart from the tags: %s", async (_, page) => {
    const link = await share("art-1", snapshot(page))
    const served = await text(link.url)
    const tags = /<meta property="og:title".*<meta name="twitter:image"[^>]*>/.exec(served)?.[0] ?? ""
    expect(tags).not.toBe("")
    expect(served.replace(tags, "")).toBe(page)
    expect(served.indexOf(tags)).toBeLessThan(200)
    expect(served.slice(0, served.indexOf(tags))).not.toMatch(/<!--(?!.*-->)/)
  })

  it("streams a long page through byte for byte, wherever the rewritten start ends", async () => {
    for (const filler of ["é", "<i>é</i>", `<b title="${"x".repeat(999)}">`]) {
      const page = `<p>start</p>${filler.repeat(Math.ceil(400_000 / filler.length))}`
      const link = await share("art-1", { ...snapshot("x"), files: [utf8File("index.html", page)] })
      const served = await text(link.url)
      expect(served.replace(/^(<meta [^>]*>)+/, "") === page).toBe(true)
    }
  })

  it("drops the author's relative image when a usable one follows", async () => {
    const page =
      '<head><meta property="og:image" content="c.png"><meta property="og:image" content="https://img.test/a.png"></head>'
    const link = await share("art-1", { ...snapshot(page), cover: jpeg("one") })
    expect((await metaTags(link.url))["og:image"]).toBe("https://img.test/a.png")
  })

  it.each([
    ["behind a megabyte of saved data", `<script>const seed = "${"x".repeat(1_100_000)}"</script>`],
    ["behind a script that names the body", '<script>const t = "<body></head>"</script>'],
  ])("finds the author's description and image %s", async (_, script) => {
    const page = `<!doctype html><html><head>${script}<meta name="description" content="Mine"><meta property="og:image:url" content="https://img.test/a.png"></head><body>v1</body></html>`
    const link = await share("art-1", { ...snapshot("x"), files: [utf8File("index.html", page)] })
    const tags = await metaTags(link.url)
    expect(tags["og:description"]).toBe("Mine")
    expect(tags["twitter:image"]).toBe("https://img.test/a.png")
    expect(tags["og:image:url"]).toBe("https://img.test/a.png")
  })

  it.each([
    ["<!doctype html>", '<meta name="description" content="the <body> tag"><p>v1</p>'],
    ["<!doctype html>", `<img src="data:,${"x".repeat(3_000_000)}">`],
    [
      `<!-- ${"x".repeat(200_000)} --><!DOCTYPE html>\n<html data-a="1 > 0"><head lang='en'>`,
      "</head><body>v1</body></html>",
    ],
    ["\ufeff<!doctype html>", "<p>v1</p>"],
    ['<?xml version="1.0"?>\n<!-- a --!><!--><!DOCTYPE html><html><head>', "</head><body>v1</body></html>"],
    ["<!foo><![CDATA[ x ]]></ foo><!doctype html><html><head>", "</head><body>v1</body></html>"],
    [`<html a=b="><head>`, `<script>let a="1"; if (2>1) x()</script></head>`],
    [`<!doctype html><html lang="en""><head data-x=it's>`, `<script>const t = "<b>it's</b>"</script></head>`],
    ["", "<header>v1</header>"],
    ["", "<!-- never closed <head>"],
  ])("puts the tags after the opening of a page, never inside another tag (%#)", async (opening, rest) => {
    const link = await share("art-1", { ...snapshot("x"), files: [utf8File("index.html", opening + rest)] })
    const served = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      await (await view(link.url)).arrayBuffer(),
    )
    expect(served.startsWith(`${opening}<meta property="og:title"`)).toBe(true)
    expect(served.endsWith(rest)).toBe(true)
  })

  it("bounds the work and the output a hostile page can cause", async () => {
    const grownBy = async (page: string) => {
      const link = await share("art-1", { ...snapshot("x"), files: [utf8File("index.html", page)] })
      return (await text(link.url)).length - page.length
    }
    const pages = [
      `<head><meta name=description content='${'"'.repeat(1_900_000)}'></head>`,
      `<head>${"<meta>".repeat(300_000)}</head>`,
      `<html ${'a="1" '.repeat(300_000)}`,
      `<html ${"a=' ".repeat(400_000)}`,
      `<html ${"a=b=".repeat(400_000)}`,
      `<html ${"a=b ".repeat(400_000)}`,
      "<!foo>".repeat(300_000),
      "<!--".repeat(400_000),
      "<!---->".repeat(250_000),
      "<script".repeat(250_000),
    ]
    for (const page of pages) {
      expect(await grownBy(page)).toBeLessThan(10_000)
    }
  })

  it("keeps a long description that has a raw ampersand near its start", async () => {
    const written = `製品Q&A${"説明".repeat(400)}`
    const page = `<head><meta name="description" content="${written}"></head>`
    const link = await share("art-1", { ...snapshot("x"), files: [utf8File("index.html", page)] })
    expect((await metaTags(link.url))["og:description"]).toBe(`${written.slice(0, 500)}…`)
  })

  it("shortens a long description without splitting an entity", async () => {
    const page = `<head><meta name="description" content="${"x".repeat(497)}&amp;${"y".repeat(50)}"></head>`
    const link = await share("art-1", snapshot(page))
    expect((await metaTags(link.url))["og:description"]).toBe(`${"x".repeat(497)}…`)
  })
})
