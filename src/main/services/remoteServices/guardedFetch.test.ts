import { createServer, type RequestListener } from "node:http"
import type { AddressInfo } from "node:net"
import { gzipSync } from "node:zlib"
import { afterEach, expect, test } from "vitest"
import { checkReachable, makeGuardedFetch, reachableFrom, secureUrl } from "./guardedFetch.ts"
import { hasSecret } from "./secretInUrl.ts"
import { makeServiceEndpoint } from "./serviceFetch.ts"

const publicService = new URL("https://mcp.example.com/mcp")
const localService = new URL("http://localhost:3000/mcp")

test.each([
  ["http://mcp.example.com/mcp", "insecureUrl"],
  ["http://192.168.1.2/mcp", "insecureUrl"],
  ["http://localhost.example.com/mcp", "insecureUrl"],
  ["file:///etc/passwd", "invalidUrl"],
  ["javascript:alert(1)", "invalidUrl"],
  ["https://user:password@mcp.example.com", "invalidUrl"],
  ["not a url", "invalidUrl"],
])("refuses %s as %s", (url, problem) => {
  expect(() => secureUrl(url)).toThrow(expect.objectContaining({ problem }))
})

test.each(["https://mcp.example.com/mcp", "http://localhost:3000", "http://127.0.0.1:3000", "http://[::1]:3000"])(
  "accepts %s",
  (url) => {
    expect(secureUrl(url).href).toContain(url)
  },
)

test.each([
  "127.0.0.1",
  "10.1.2.3",
  "172.20.0.1",
  "192.168.0.1",
  "169.254.169.254",
  "100.100.100.100",
  "0.0.0.0",
  "::1",
  "::",
  "fe80::1",
  "fd00::1",
  "::ffff:10.0.0.1",
  "::ffff:169.254.169.254",
  "64:ff9b::a00:1",
])("a public service cannot send HinaCode to %s", (address) => {
  expect(reachableFrom(publicService)("elsewhere.example.com", address)).toBe(false)
})

test("public addresses, the host the user typed, and loopback from a loopback service are reachable", () => {
  expect(reachableFrom(publicService)("auth.example.com", "93.184.216.34")).toBe(true)
  expect(reachableFrom(publicService)("mcp.example.com", "10.0.0.5")).toBe(true)
  expect(reachableFrom(localService)("127.0.0.1", "127.0.0.1")).toBe(true)
  expect(reachableFrom(localService)("router.example.com", "192.168.0.1")).toBe(false)
})

test("addresses are checked for literal IPs and again after a name resolves", async () => {
  const fetch = makeGuardedFetch(publicService)
  await expect(fetch("https://169.254.169.254/latest")).rejects.toMatchObject({ problem: "blockedAddress" })
  await expect(fetch("http://127.0.0.1:1/token")).rejects.toMatchObject({ problem: "blockedAddress" })
  await expect(fetch("https://localhost:8443/token")).rejects.toMatchObject({ problem: "blockedAddress" })
})

const closers: Array<() => void> = []
afterEach(() => {
  for (const close of closers.splice(0)) close()
})

const serve = async (listener: RequestListener) => {
  const server = createServer(listener)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  closers.push(() => server.close())
  return new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`)
}

test("a redirect is handed back, not followed", async () => {
  let followed = 0
  const url = await serve((request, response) => {
    if (request.url === "/other") followed++
    response.writeHead(request.url === "/other" ? 200 : 307, { location: "/other" }).end()
  })
  expect((await makeGuardedFetch(url)(url)).status).toBe(307)
  expect(followed).toBe(0)
})

test("the size limit counts unpacked bytes, over all answers", async () => {
  const packed = gzipSync("x".repeat(60_000))
  const url = await serve((_, response) => void response.writeHead(200, { "content-encoding": "gzip" }).end(packed))
  const fetch = makeGuardedFetch(url, 100_000)
  expect(await (await fetch(url)).text()).toHaveLength(60_000)
  await expect((await fetch(url)).text()).rejects.toMatchObject({ problem: "tooLarge" })
})

test("a token never goes to another origin", async () => {
  const seen: Array<string | undefined> = []
  const url = await serve((_, response) => void response.end())
  const other = await serve((request, response) => {
    seen.push(request.headers["authorization"])
    response.end()
  })
  const tokens = {
    current: () => Promise.resolve("secret"),
    renew: () => Promise.resolve("secret"),
    refuse: () => Promise.resolve(),
  }
  const endpoint = makeServiceEndpoint(url, makeGuardedFetch(url), tokens)
  await expect(endpoint.fetch(other)).rejects.toMatchObject({ problem: "blockedAddress" })
  await expect(endpoint.sendOnce(other, {}, () => undefined)).rejects.toMatchObject({ problem: "blockedAddress" })
  expect(seen).toEqual([])
})

test("the page opened in the browser cannot be on a private network, except loopback for a local service", async () => {
  await expect(checkReachable(publicService, "https://192.168.1.1/a")).rejects.toMatchObject({
    problem: "blockedAddress",
  })
  await expect(checkReachable(publicService, "https://localhost/a")).rejects.toMatchObject({
    problem: "blockedAddress",
  })
  await expect(checkReachable(localService, "http://127.0.0.1:4000/a")).resolves.toBeUndefined()
})

test.each([
  ["https://mcp.example.com/mcp?api_key=1", true],
  ["https://mcp.example.com/mcp?accessToken=1", true],
  ["https://mcp.example.com/s/ZmFrZTEyMzQ1Njc4OTBhYmNkZWZnaGlqa2xtbm9w/mcp", true],
  ["https://mcp.example.com/sk-abcdef123456789/mcp", true],
  ["https://mcp.example.com/mcp?project_ref=abcdefghijklmnopqrst&read_only=true", false],
  ["https://mcp.example.com/0b5b0b9e-5b0a-4b0e-8b0a-0b5b0b9e5b0a/mcp", false],
  ["https://mcp.example.com/mcp?keyboard=us", false],
  ["https://mcp.example.com/api-documentation/mcp", false],
  ["https://mcp.example.com/key_management_service/mcp", false],
  ["https://mcp.example.com/my-company-production-mcp-server-v2/mcp", false],
])("%s carries a key: %s", (url, expected) => {
  expect(hasSecret(new URL(url))).toBe(expected)
})
