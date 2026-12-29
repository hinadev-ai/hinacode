const RESOURCE_PATH = "/_r/"
const PAGE_TIMEOUT_MS = 30_000

self.addEventListener("install", () => self.skipWaiting())
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()))
self.addEventListener("message", (event) => {
  if (event.data?.type === "hinacode.claim") event.waitUntil(self.clients.claim())
})

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin || !url.pathname.startsWith(RESOURCE_PATH)) return
  event.respondWith(answer(event))
})

const pageFor = async (event) => {
  const own = event.clientId ? await self.clients.get(event.clientId) : undefined
  if (own?.frameType === "top-level") return own
  const pages = await self.clients.matchAll({ type: "window" })
  return pages.find((page) => page.frameType === "top-level")
}

const respond = (request, { status, headers, body }) => {
  const [, first, last] = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get("range") ?? "") ?? []
  if (status !== 200 || body === null || first === undefined) return new Response(body, { status, headers })
  const size = body.byteLength
  const start = Number(first)
  if (start >= size) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } })
  const end = last === "" ? size - 1 : Math.min(Number(last), size - 1)
  return new Response(body.slice(start, end + 1), {
    status: 206,
    headers: { ...headers, "accept-ranges": "bytes", "content-range": `bytes ${start}-${end}/${size}` },
  })
}

const answer = async (event) => {
  const page = await pageFor(event)
  if (page === undefined) return new Response(null, { status: 503 })
  const channel = new MessageChannel()
  const reply = new Promise((resolve) => {
    const timeout = setTimeout(() => resolve({ status: 504, headers: {}, body: null }), PAGE_TIMEOUT_MS)
    channel.port1.addEventListener("message", (message) => {
      clearTimeout(timeout)
      resolve(message.data)
    })
    channel.port1.start()
  })
  page.postMessage({ type: "hinacode.resource", url: event.request.url, destination: event.request.destination }, [
    channel.port2,
  ])
  return respond(event.request, await reply)
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close()
  event.waitUntil(openNotifiedPage(event.notification.data ?? {}))
})

const openNotifiedPage = async ({ click, page: pageUrl }) => {
  const pages = (await self.clients.matchAll({ type: "window" })).filter((page) => page.frameType === "top-level")
  const page = pages.find((candidate) => candidate.url === pageUrl) ?? pages[0]
  if (page === undefined) return self.clients.openWindow("/")
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Client.postMessage takes no targetOrigin
  if (click !== undefined) page.postMessage({ type: "hinacode.notificationClick", click })
  await page.focus()
}
