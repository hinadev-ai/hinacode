import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, onTestFinished, test } from "vitest"
import { handleArtifactRequest } from "./http.ts"
import { openArtifactStore } from "./store.ts"

const publishedStore = async () => {
  const root = mkdtempSync(join(tmpdir(), "hinacode-artifacts-"))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const store = openArtifactStore(root)
  const artifact = await store.publish({
    title: "Page",
    files: [
      { path: "index.html", content: '<script src="assets/app.js"></script>' },
      { path: "assets/app.js", content: "document.title = 'ok'" },
    ],
  })
  const get = (path: string, init?: RequestInit) =>
    handleArtifactRequest(store, new Request(`http://localhost${path}`, init))
  return { id: artifact.id, get }
}

describe("handleArtifactRequest", () => {
  test("serves the entry for an empty path with the sandbox headers", async () => {
    const { id, get } = await publishedStore()
    const response = await get(`/${id}/`)

    expect(response.status).toBe(200)
    expect(Object.fromEntries(response.headers)).toEqual({
      "content-type": "text/html; charset=utf-8",
      "accept-ranges": "bytes",
      "content-security-policy": "sandbox allow-scripts",
      "access-control-allow-origin": "null",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    })
    expect(await response.text()).toBe('<script src="assets/app.js"></script>')
  })

  test("serves a CSV as plain text so the preview shows it instead of downloading it", async () => {
    const root = mkdtempSync(join(tmpdir(), "hinacode-artifacts-"))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))
    const store = openArtifactStore(root)
    const { id } = await store.publish({
      title: "Data",
      entry: "data.csv",
      files: [{ path: "data.csv", content: "a,b\n" }],
    })
    const response = await handleArtifactRequest(store, new Request(`http://localhost/${id}/data.csv`))

    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8")
  })

  test("serves nested files with their type", async () => {
    const { id, get } = await publishedStore()
    const response = await get(`/${id}/assets/app.js`)

    expect(response.headers.get("content-type")).toBe("text/javascript; charset=utf-8")
    expect(await response.text()).toBe("document.title = 'ok'")
  })

  test("answers a Range request with only those bytes so video and audio can seek", async () => {
    const { id, get } = await publishedStore()
    const response = await get(`/${id}/assets/app.js`, { headers: { range: "bytes=9-13" } })

    expect(response.status).toBe(206)
    expect(response.headers.get("content-range")).toBe("bytes 9-13/21")
    expect(response.headers.get("content-length")).toBe("5")
    expect(response.headers.get("accept-ranges")).toBe("bytes")
    expect(await response.text()).toBe("title")
  })

  test("answers 416 for a range past the end of the file", async () => {
    const { id, get } = await publishedStore()
    const response = await get(`/${id}/assets/app.js`, { headers: { range: "bytes=50-" } })

    expect(response.status).toBe(416)
    expect(response.headers.get("content-range")).toBe("bytes */21")
  })

  test("ignores a Range header on HEAD and for units other than bytes", async () => {
    const { id, get } = await publishedStore()

    expect((await get(`/${id}/assets/app.js`, { method: "HEAD", headers: { range: "bytes=0-1" } })).status).toBe(200)
    expect((await get(`/${id}/assets/app.js`, { headers: { range: "widgets=50-" } })).status).toBe(200)
  })

  test("answers 404 for unknown artifacts, files and escapes", async () => {
    const { id, get } = await publishedStore()
    for (const path of [
      "/nope/",
      `/${id}/missing.html`,
      `/${id}/assets%2F..%2F..%2Fartifact.json`,
      `/${id}/%E0%A4%A`,
    ]) {
      expect((await get(path)).status, path).toBe(404)
    }
  })
})
