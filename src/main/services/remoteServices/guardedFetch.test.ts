import { expect, test } from "vitest"
import { makeGuardedFetch, reachableFrom, secureUrl } from "./guardedFetch.ts"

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
