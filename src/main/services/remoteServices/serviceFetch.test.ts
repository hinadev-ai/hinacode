import { expect, it } from "vitest"
import { makeServiceEndpoint, redactJson } from "./serviceFetch.ts"

it("a renewed token that starts with the old one is taken out whole", async () => {
  const url = new URL("https://studio.example/mcp")
  const statuses = [401, 200]
  const endpoint = makeServiceEndpoint(url, async () => new Response(null, { status: statuses.shift() ?? 200 }), {
    current: async () => "session-abc",
    renew: async () => "session-abc.v2secret",
    refuse: async () => {},
  })
  await endpoint.fetch(url)
  expect(endpoint.redact("got session-abc.v2secret and session-abc")).toBe("got [redacted] and [redacted]")
})

const endpointAfterSending = async (token: string) => {
  const url = new URL("https://studio.example/mcp")
  const endpoint = makeServiceEndpoint(url, async () => new Response(null, { status: 200 }), {
    current: async () => token,
    renew: async () => token,
    refuse: async () => {},
  })
  await endpoint.fetch(url)
  return endpoint
}

it.each(["a", "k3y", "1234567", "a.b+c/="])(
  "the short token %s is taken out wherever it stands alone",
  async (token) => {
    const endpoint = await endpointAfterSending(token)
    for (const [before, after] of [
      ["", ""],
      ["Bearer ", "."],
      ["token=", "&next"],
      ["line\n", "\nline"],
      ['{"error":"line\\n', '\\u0020"}'],
      ["sk_", "_end"],
    ] as const) {
      expect(endpoint.redact(`${before}${token}${after}`)).toBe(`${before}[redacted]${after}`)
    }
  },
)

it("a short token leaves longer words that contain it alone", async () => {
  const endpoint = await endpointAfterSending("cat")
  expect(endpoint.redact("category concat cat2 cat")).toBe("category concat cat2 [redacted]")
})

it("taking a token out of JSON keeps it valid, whatever the token looks like", async () => {
  const numeric = await endpointAfterSending("12345678")
  expect(redactJson(numeric, { page: 1, id: 12345678, more: ["is 12345678", null, true] })).toEqual({
    page: 1,
    id: "[redacted]",
    more: ["is [redacted]", null, true],
  })
  const short = await endpointAfterSending("7")
  expect(redactJson(short, { "7": "7", size: 17, next: "line\n7" })).toEqual({
    "[redacted]": "[redacted]",
    size: 17,
    next: "line\n[redacted]",
  })
  const quoted = await endpointAfterSending('quoted"token')
  expect(redactJson(quoted, { text: 'got quoted"token' })).toEqual({ text: "got [redacted]" })
})

it("an empty token takes nothing out", async () => {
  const endpoint = await endpointAfterSending("")
  expect(endpoint.redact("nothing to hide")).toBe("nothing to hide")
})
