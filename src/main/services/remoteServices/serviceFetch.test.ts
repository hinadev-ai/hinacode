import { expect, it } from "vitest"
import { makeServiceEndpoint } from "./serviceFetch.ts"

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
