import { encodeKey, generateKeyPair } from "@shared/noise.ts"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { create } from "zustand"
import type { Server } from "@/lib/connection"
import { pkcePair, signInUrl } from "@/lib/relay-account"
import type { StoredServer } from "@/lib/stored-target"

const connection = vi.hoisted(() => ({ store: null as unknown }))
const saved = vi.hoisted((): unknown[] => [])
vi.mock("@/lib/connection", () => {
  const useConnection = create<{ servers: readonly Server[] }>()(() => ({ servers: [] }))
  connection.store = useConnection
  return {
    useConnection,
    storedServers: () => useConnection.getState().servers,
    setServers: (servers: readonly StoredServer[]) =>
      useConnection.setState({ servers: servers.map((server) => ({ ...server, status: "connecting" }) as Server) }),
    devicePublicKey: () => "phone-key",
    retryRefusedRelayServers: () => {},
  }
})
vi.mock("@/lib/storage", () => ({
  loadRelayAccount: async () => null,
  saveRelayAccount: async (account: unknown) => void saved.push(account),
  clearRelayAccount: async () => {},
}))
vi.mock("@/stores/threads", () => ({ useThreads: { getState: () => ({ load: async () => {} }) } }))
vi.mock("@/stores/pull-requests", () => ({ usePullRequests: { getState: () => ({ load: async () => {} }) } }))

const { useRelayAccount } = await import("./relay-account")
const useConnection = connection.store as typeof import("@/lib/connection").useConnection

const serviceUrl = "https://relay.example.com"
const callback = "hinacode://signed-in?code=abc"
const random = new Uint8Array(32).fill(7)
const signInWith = (authenticate: (url: string, redirectUri: string) => Promise<string | null>) =>
  useRelayAccount.getState().signIn({ serviceUrl, deviceName: "iPhone", random, authenticate })

const FIRST_KEY = encodeKey(generateKeyPair().publicKey)
const RESET_KEY = encodeKey(generateKeyPair().publicKey)

let key: string
let syncs: number
let exchanged: unknown[]
let asked: string[]

const machine = () => ({
  environmentId: "env-a",
  name: "Studio",
  pairing: { hosts: ["192.168.1.5"], port: 47821, key, relay: "studio.relay.example.com" },
})

const refuse = () =>
  useConnection.setState((state) => ({
    servers: state.servers.map((server) => ({ ...server, status: "unauthorized", refusal: "refused" })),
  }))

const relay = (machines: () => Response) => async (url: string, init?: RequestInit) => {
  asked.push(`${init?.method ?? "GET"} ${new URL(url).pathname}${init?.body === undefined ? "" : ` ${init.body}`}`)
  if (url.endsWith("/v1/device/key")) return new Response(null, { status: 204 })
  if (url.endsWith("/v1/sign-in-codes/exchange")) {
    exchanged.push(JSON.parse(String(init?.body)))
    return new Response(JSON.stringify({ credential: "device" }), { status: 200 })
  }
  if (url.endsWith("/v1/device")) return new Response(null, { status: 204 })
  if (url.endsWith("/v1/account")) {
    return new Response(JSON.stringify({ name: "Kalan", email: null, imageUrl: "https://img.example.com/k" }))
  }
  syncs++
  return machines()
}

beforeEach(async () => {
  vi.useFakeTimers()
  key = FIRST_KEY
  syncs = 0
  exchanged = []
  asked = []
  saved.length = 0
  vi.stubGlobal("fetch", relay(() => new Response(JSON.stringify({ machines: [machine()] }), { status: 200 })))
})

afterEach(async () => {
  await useRelayAccount.getState().signOut()
  useConnection.setState({ servers: [] })
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it("signs in through the redirect, saves the account and syncs", async () => {
  const opened: { url: string; redirectUri: string }[] = []
  expect(
    await signInWith(async (url, redirectUri) => {
      opened.push({ url, redirectUri })
      return callback
    }),
  ).toBeNull()

  const { verifier, challenge } = pkcePair(random)
  expect(opened).toEqual([
    { url: signInUrl(serviceUrl, { redirectUri: "hinacode://signed-in", challenge, name: "iPhone" }), redirectUri: "hinacode://signed-in" },
  ])
  expect(exchanged).toEqual([{ code: "abc", codeVerifier: verifier }])
  expect(saved).toEqual([{ serviceUrl, credential: "device" }])
  expect(syncs).toBe(1)
  expect(useRelayAccount.getState()).toMatchObject({
    serviceUrl,
    machines: 1,
    error: null,
    name: "Kalan",
    avatarUrl: "https://img.example.com/k",
  })
})

it("stays signed out without an error when the person closes the sign-in", async () => {
  expect(await signInWith(async () => null)).toBeNull()
  expect(exchanged).toEqual([])
  expect(saved).toEqual([])
  expect(useRelayAccount.getState().serviceUrl).toBeNull()
})

it("keeps the credential when the first sync fails, and says why", async () => {
  vi.stubGlobal("fetch", relay(() => new Response(null, { status: 503 })))
  await signInWith(async () => callback)
  expect(saved).toEqual([{ serviceUrl, credential: "device" }])
  expect(useRelayAccount.getState().serviceUrl).toBe(serviceUrl)
  expect(useRelayAccount.getState().error).not.toBeNull()
})

it("discards the redirect when logout happens while the sign-in is open", async () => {
  let redirect: (url: string | null) => void = () => {}
  const signingIn = signInWith(() => new Promise((resolve) => (redirect = resolve)))

  await useRelayAccount.getState().signOut()
  redirect(callback)

  expect(await signingIn).toBeNull()
  expect(exchanged).toEqual([])
  expect(saved).toEqual([])
  expect(useRelayAccount.getState().serviceUrl).toBeNull()
})

it("revokes the credential and stays signed out when logout beats the exchange", async () => {
  let answer: (response: Response) => void = () => {}
  const revoked: string[] = []
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/v1/sign-in-codes/exchange")) return new Promise<Response>((resolve) => (answer = resolve))
    if (url.endsWith("/v1/device")) {
      revoked.push(url)
      return new Response(null, { status: 204 })
    }
    return new Response(JSON.stringify({ machines: [machine()] }), { status: 200 })
  })
  const signingIn = signInWith(async () => callback)
  await vi.advanceTimersByTimeAsync(0)

  await useRelayAccount.getState().signOut()
  answer(new Response(JSON.stringify({ credential: "device" }), { status: 200 }))
  await signingIn

  expect(useRelayAccount.getState().serviceUrl).toBeNull()
  expect(saved).toEqual([])
  expect(revoked).toHaveLength(1)
})

describe("while signed in", () => {
  beforeEach(async () => {
    await signInWith(async () => callback)
    syncs = 0
  })

  it("registers this device's key before it lists the machines", async () => {
    asked = []
    await useRelayAccount.getState().sync()
    expect(asked.slice(0, 2)).toEqual(['PUT /v1/device/key {"key":"phone-key"}', "GET /v1/machines"])
  })

  it("trusts the relay's current key when the relay lists another one", async () => {
    expect(useConnection.getState().servers[0]).toMatchObject({ key: FIRST_KEY, verified: true })
    key = RESET_KEY
    refuse()
    await useRelayAccount.getState().sync()
    expect(syncs).toBe(1)
    expect(useConnection.getState().servers[0]).toMatchObject({ key: RESET_KEY, verified: true, status: "connecting" })
  })
})
