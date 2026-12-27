import { lookup } from "node:dns"
import { BlockList, isIP, type LookupFunction } from "node:net"
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js"
import { Agent, fetch } from "undici"
import { failWith, RemoteServiceError } from "./problem.ts"

const MAX_RESPONSE_BYTES = 64 * 1024 * 1024
const CONNECT_TIMEOUT_MS = 10_000
export const CALL_TIMEOUT_MS = 60 * 60 * 1000
const BODILESS = new Set([204, 205, 304])

const blockList = (subnets: ReadonlyArray<readonly [string, number]>) => {
  const list = new BlockList()
  for (const [network, prefix] of subnets) list.addSubnet(network, prefix, isIP(network) === 6 ? "ipv6" : "ipv4")
  return list
}

const loopbackAddresses = blockList([
  ["127.0.0.0", 8],
  ["::1", 128],
])

const internalAddresses = blockList([
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
  ["::", 128],
  ["::1", 128],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
])

const isIn = (list: BlockList, address: string) => list.check(address, isIP(address) === 6 ? "ipv6" : "ipv4")

const hostOf = (url: URL) => url.hostname.replace(/^\[|\]$/g, "")

const isLoopbackHost = (host: string) => host === "localhost" || (isIP(host) !== 0 && isIn(loopbackAddresses, host))

export const secureUrl = (value: string | URL): URL => {
  const url = URL.parse(String(value))
  if (url === null || !/^https?:$/.test(url.protocol) || url.username !== "" || url.password !== "") {
    return failWith("invalidUrl")
  }
  if (url.protocol === "http:" && !isLoopbackHost(hostOf(url))) return failWith("insecureUrl")
  return url
}

export const reachableFrom = (service: URL) => {
  const serviceHost = hostOf(service)
  return (host: string, address: string) =>
    host === serviceHost ||
    !isIn(internalAddresses, address) ||
    (isLoopbackHost(serviceHost) && isIn(loopbackAddresses, address))
}

const asProblem = (error: unknown) => {
  if (error instanceof RemoteServiceError) return error
  const cause = error instanceof Error ? error.cause : undefined
  if (cause instanceof RemoteServiceError) return cause
  return new RemoteServiceError({ problem: "unreachable" })
}

export const makeGuardedFetch = (service: URL): FetchLike => {
  const reachable = reachableFrom(service)
  const guardedLookup: LookupFunction = (host, options, callback) =>
    lookup(host, { ...options, all: true }, (error, addresses) => {
      const [first] = addresses ?? []
      if (error || first === undefined) return callback(error ?? new Error(`No address for ${host}`), [])
      if (!addresses.every(({ address }) => reachable(host, address))) {
        return callback(new RemoteServiceError({ problem: "blockedAddress" }), [])
      }
      return options.all ? callback(null, addresses) : callback(null, first.address, first.family)
    })
  const dispatcher = new Agent({
    headersTimeout: CALL_TIMEOUT_MS,
    bodyTimeout: CALL_TIMEOUT_MS,
    maxResponseSize: MAX_RESPONSE_BYTES,
    connect: { lookup: guardedLookup, timeout: CONNECT_TIMEOUT_MS },
  })
  return async (input, init) => {
    const url = secureUrl(input)
    const host = hostOf(url)
    if (isIP(host) !== 0 && !reachable(host, host)) return failWith("blockedAddress")
    const options = { ...init, redirect: "manual", dispatcher } as Parameters<typeof fetch>[1]
    const response = await fetch(url, options).catch((error: unknown) => {
      if (init?.signal?.aborted && init.signal.reason?.name !== "TimeoutError") throw error
      throw asProblem(error)
    })
    // FIXME: the MCP SDK reads OAuth errors only from the global Response class, which undici's is not
    return new Response(BODILESS.has(response.status) ? null : (response.body as ReadableStream | null), {
      status: response.status,
      statusText: response.statusText,
      headers: [...response.headers],
    })
  }
}
