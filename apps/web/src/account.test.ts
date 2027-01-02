import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Clerk } from "./clerk.ts"

const clerk = vi.hoisted(() => ({
  isSignedIn: true,
  user: { id: "user-a" },
  session: { getToken: async () => "session-token" },
  load: async () => undefined,
  mountSignIn: () => undefined,
  unmountSignIn: () => undefined,
  signOut: async () => undefined,
}))

const clearOutbox = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock("@/lib/outboxStore.ts", () => ({ clearOutbox }))

vi.mock("./clerk.ts", () => ({ loadClerk: async (): Promise<Clerk> => clerk }))

const { openSignIn, signOutDevice, storedAccount } = await import("./account.ts")

const serviceUrl = "https://relay.test"

const memoryStorage = (): Storage => {
  const items = new Map<string, string>()
  return {
    get length() {
      return items.size
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => void items.delete(key),
    setItem: (key, value) => void items.set(key, value),
  }
}

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } })

const relay = () => {
  const requests: Array<string> = []
  const fetch = async (input: string, init?: RequestInit) => {
    const path = new URL(input).pathname
    requests.push(`${init?.method ?? "GET"} ${path}`)
    if (path === "/v1/config") return json({ clerkPublishableKey: "pk_test_key" })
    if (path === "/v1/device") return new Response(null, { status: 204 })
    if (path === "/v1/devices") return json({ credential: "new-credential" })
    return json({ machines: [] })
  }
  return { requests, fetch }
}

describe("signOutDevice", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage())
    clerk.isSignedIn = true
  })
  afterEach(() => vi.unstubAllGlobals())

  it("does not create a new device on the next load when Clerk keeps its session", async () => {
    const server = relay()
    vi.stubGlobal("fetch", server.fetch)
    clerk.signOut = () => Promise.reject(new Error("Clerk is unavailable"))

    await signOutDevice({ serviceUrl, credential: "old-credential" })
    const step = await openSignIn(serviceUrl, () => undefined).step

    expect(step._tag).not.toBe("signingIn")
    expect(server.requests).not.toContain("POST /v1/devices")
    expect(storedAccount()).toBeNull()
  })

  it("signs in again only after the user signs in to Clerk deliberately", async () => {
    const server = relay()
    vi.stubGlobal("fetch", server.fetch)
    clerk.signOut = () => Promise.reject(new Error("Clerk is unavailable"))
    await signOutDevice({ serviceUrl, credential: "old-credential" })

    clerk.signOut = async () => {
      clerk.isSignedIn = false
    }
    const afterSignOut = await openSignIn(serviceUrl, () => undefined).step
    clerk.isSignedIn = true
    const afterSignIn = await openSignIn(serviceUrl, () => undefined).step

    expect(afterSignOut._tag).toBe("signIn")
    expect(afterSignIn._tag).toBe("signingIn")
  })
})

describe("waiting messages", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage())
    vi.stubGlobal("fetch", relay().fetch)
    clerk.isSignedIn = true
    clearOutbox.mockReset()
    clearOutbox.mockResolvedValue(undefined)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    clerk.user = { id: "user-a" }
  })

  const signIn = async (id: string) => {
    clerk.user = { id }
    localStorage.removeItem("hinacode.relayAccount")
    const step = await openSignIn(serviceUrl, () => undefined).step
    return step._tag === "signingIn" ? step.approval : step
  }

  it("stay when the same account signs in again and go before another one does", async () => {
    await signIn("user-a")
    clearOutbox.mockClear()
    await signIn("user-a")
    expect(clearOutbox).not.toHaveBeenCalled()
    await signIn("user-b")
    expect(clearOutbox).toHaveBeenCalledOnce()
  })

  it("keep another account out when they cannot be cleared", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    await signIn("user-a")
    clearOutbox.mockRejectedValue(new Error("The storage is locked"))
    expect((await signIn("user-b"))._tag).toBe("failed")
    expect(storedAccount()).toBeNull()
  })
})
