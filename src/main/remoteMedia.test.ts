import { describe, expect, test } from "@effect/vitest"
import { remoteMediaUrl } from "../shared/channels.ts"
import {
  fetchRemoteMedia,
  isPublicAddress,
  publicLookup,
  remoteMediaRequest,
  remoteMediaTarget,
} from "./remoteMedia.ts"

describe("isPublicAddress", () => {
  test.each([
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.31.0.1",
    "192.168.1.1",
    "198.18.0.1",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:8.8.8.8",
    "64:ff9b::7f00:1",
    "fc00::1",
    "fe80::1",
    "ff02::1",
    "2001::1",
    "2001:db8::1",
    "2002:7f00:1::",
    "example.com",
  ])("refuses %s", (address) => expect(isPublicAddress(address)).toBe(false))

  test.each(["8.8.8.8", "172.32.0.1", "2606:4700::1111"])("allows %s", (address) =>
    expect(isPublicAddress(address)).toBe(true),
  )
})

describe("remoteMediaTarget", () => {
  test.each([
    "http://example.com/a.mp4",
    "https://example.com:8443/a.mp4",
    "https://user:pass@example.com/a.mp4",
    "https://127.0.0.1/a.mp4",
    "https://0x7f.1/a.mp4",
    "https://2130706433/a.mp4",
    "https://[::1]/a.mp4",
    "file:///etc/passwd",
    "",
  ])("refuses %s", (url) => {
    expect(remoteMediaTarget(url)).toBeNull()
    expect(remoteMediaRequest(remoteMediaUrl(url))).toBeNull()
  })

  test("keeps the query and drops the fragment", () => {
    expect(remoteMediaRequest(remoteMediaUrl("https://example.com/a.mp4?sig=1%2F2#t=3"))).toBe(
      "https://example.com/a.mp4?sig=1%2F2",
    )
  })
})

test("a name that resolves to a private address is refused at connection time", async () => {
  const error = await new Promise((resolve) => publicLookup("localhost", { all: true }, resolve))
  expect(String(error)).toContain("not a public address")
})

const video = (init: ResponseInit = {}) =>
  new Response("clip", { status: 200, ...init, headers: { "content-type": "video/mp4", ...init.headers } })
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } })

describe("fetchRemoteMedia", () => {
  test("passes the range through and keeps only media headers", async () => {
    const seen: Array<Record<string, string>> = []
    const response = await fetchRemoteMedia("https://example.com/a.mp4", "bytes=2-3", async (_url, headers) => {
      seen.push(headers)
      return video({ status: 206, headers: { "content-range": "bytes 2-3/4", "x-tracking": "1", link: "<a>" } })
    })
    expect(seen).toEqual([{ accept: "image/*,video/*,audio/*", "accept-encoding": "identity", range: "bytes=2-3" }])
    expect(response.status).toBe(206)
    expect(response.headers.get("content-range")).toBe("bytes 2-3/4")
    expect(response.headers.get("x-tracking")).toBeNull()
  })

  test("follows a safe redirect", async () => {
    const seen: Array<string> = []
    const response = await fetchRemoteMedia("https://example.com/a.mp4", null, async (url) => {
      seen.push(url)
      return seen.length === 1 ? redirect("/b.mp4") : video()
    })
    expect(seen).toEqual(["https://example.com/a.mp4", "https://example.com/b.mp4"])
    expect(await response.text()).toBe("clip")
  })

  test.each(["http://example.com/b.mp4", "https://169.254.169.254/latest", "https://[::1]/", "file:///etc/passwd"])(
    "stops at a redirect to %s",
    async (location) => {
      let calls = 0
      const response = await fetchRemoteMedia("https://example.com/a.mp4", null, async () => {
        calls++
        return redirect(location)
      })
      expect([response.status, calls]).toEqual([502, 1])
    },
  )

  test("gives up on a redirect loop", async () => {
    let calls = 0
    const response = await fetchRemoteMedia("https://example.com/a.mp4", null, async () => {
      calls++
      return redirect("https://example.com/a.mp4")
    })
    expect([response.status, calls]).toEqual([502, 4])
  })

  test("refuses anything that is not media", async () => {
    const page = async () => new Response("<html>", { headers: { "content-type": "text/html" } })
    expect((await fetchRemoteMedia("https://example.com/", null, page)).status).toBe(415)
  })
})
