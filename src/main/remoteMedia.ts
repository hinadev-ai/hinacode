import { lookup } from "node:dns"
import { BlockList, isIP, type LookupFunction } from "node:net"
import { Agent, fetch } from "undici"
import { REMOTE_MEDIA_PROTOCOL } from "../shared/channels.ts"

const MAX_REDIRECTS = 3
const TIMEOUT_MS = 15_000
const PLAYABLE = /^(?:image|video|audio)\//
const PASSED_HEADERS = ["content-type", "content-length", "content-range", "accept-ranges"]

const listOf = (family: "ipv4" | "ipv6", subnets: ReadonlyArray<readonly [string, number]>) => {
  const list = new BlockList()
  for (const [address, prefix] of subnets) list.addSubnet(address, prefix, family)
  return list
}

const reservedV4 = listOf("ipv4", [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
])
const globalV6 = listOf("ipv6", [["2000::", 3]])
const reservedV6 = listOf("ipv6", [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
])

export const isPublicAddress = (address: string) => {
  const family = isIP(address)
  if (family === 4) return !reservedV4.check(address, "ipv4")
  return family === 6 && globalV6.check(address, "ipv6") && !reservedV6.check(address, "ipv6")
}

export const remoteMediaTarget = (url: string): string | null => {
  const parsed = URL.parse(url)
  if (parsed?.protocol !== "https:" || parsed.port !== "" || parsed.username !== "" || parsed.password !== "")
    return null
  const address = parsed.hostname.replace(/^\[|\]$/g, "")
  if (isIP(address) !== 0 && !isPublicAddress(address)) return null
  parsed.hash = ""
  return parsed.href
}

export const remoteMediaRequest = (url: string): string | null => {
  const parsed = URL.parse(url)
  if (parsed?.protocol !== `${REMOTE_MEDIA_PROTOCOL}:` || parsed.host !== "media") return null
  try {
    return remoteMediaTarget(decodeURIComponent(parsed.pathname.slice(1)))
  } catch {
    return null
  }
}

export const publicLookup: LookupFunction = (hostname, options, callback) =>
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error !== null) return callback(error, "")
    const [first] = addresses
    if (first === undefined || addresses.some(({ address }) => !isPublicAddress(address)))
      return callback(new Error(`${hostname} is not a public address`), "")
    return options.all === true ? callback(null, addresses) : callback(null, first.address, first.family)
  })

const publicOnly = new Agent({ connect: { lookup: publicLookup, timeout: TIMEOUT_MS }, headersTimeout: TIMEOUT_MS })

type Send = (url: string, headers: Record<string, string>) => Promise<Pick<Response, "status" | "headers" | "body">>

const send: Send = async (url, headers) =>
  (await fetch(url, {
    redirect: "manual",
    credentials: "omit",
    referrerPolicy: "no-referrer",
    headers,
    dispatcher: publicOnly,
  })) as unknown as Response

export const fetchRemoteMedia = async (start: string, range: string | null, request = send): Promise<Response> => {
  let url = remoteMediaTarget(start)
  for (let hop = 0; hop <= MAX_REDIRECTS && url !== null; hop++) {
    const headers = { accept: "image/*,video/*,audio/*", "accept-encoding": "identity" }
    const response = await request(url, range === null ? headers : { ...headers, range }).catch(() => null)
    if (response === null) return new Response(null, { status: 502 })
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel()
      const location = response.headers.get("location")
      url = location === null ? null : remoteMediaTarget(URL.parse(location, url)?.href ?? "")
      continue
    }
    if (response.status !== 200 && response.status !== 206) {
      await response.body?.cancel()
      return new Response(null, { status: response.status === 416 ? 416 : 502 })
    }
    if (!PLAYABLE.test(response.headers.get("content-type") ?? "")) {
      await response.body?.cancel()
      return new Response(null, { status: 415 })
    }
    const passed = new Headers({ "content-security-policy": "sandbox", "x-content-type-options": "nosniff" })
    for (const name of PASSED_HEADERS) {
      const value = response.headers.get(name)
      if (value !== null) passed.set(name, value)
    }
    return new Response(response.body, { status: response.status, headers: passed })
  }
  return new Response(null, { status: 502 })
}
