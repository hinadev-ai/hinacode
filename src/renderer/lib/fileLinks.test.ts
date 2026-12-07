import { describe, expect, test } from "@effect/vitest"
import { parseFileLink } from "./fileLinks.ts"

const folder = "/home/me/project"

describe("parseFileLink", () => {
  test("opens a relative path from the thread folder", () => {
    expect(parseFileLink("src/a.ts", folder)).toStrictEqual({ path: "src/a.ts", line: null })
    expect(parseFileLink("./src/a.ts", folder)).toStrictEqual({ path: "src/a.ts", line: null })
    expect(parseFileLink("README.md", folder)).toStrictEqual({ path: "README.md", line: null })
  })

  test("opens an absolute path inside the thread folder relative to it", () => {
    expect(parseFileLink("/home/me/project/src/a.ts", folder)).toStrictEqual({ path: "src/a.ts", line: null })
    expect(parseFileLink("/home/me/project/src/a.ts", `${folder}/`)).toStrictEqual({ path: "src/a.ts", line: null })
  })

  test("opens a file URL, decoding its escapes", () => {
    expect(parseFileLink("file:///home/me/project/src/my%20file.ts", folder)).toStrictEqual({
      path: "src/my file.ts",
      line: null,
    })
    expect(parseFileLink("file:///home/me/project/src/a.ts#L9", folder)).toStrictEqual({ path: "src/a.ts", line: 9 })
  })

  test("decodes the escapes Markdown adds to a link target", () => {
    expect(parseFileLink("docs/%E8%A8%AD%E8%A8%88.md", folder)).toStrictEqual({ path: "docs/設計.md", line: null })
  })

  test("reads the line from a colon or a GitHub style anchor", () => {
    expect(parseFileLink("src/a.ts:42", folder)).toStrictEqual({ path: "src/a.ts", line: 42 })
    expect(parseFileLink("src/a.ts:42:7", folder)).toStrictEqual({ path: "src/a.ts", line: 42 })
    expect(parseFileLink("README.md:3", folder)).toStrictEqual({ path: "README.md", line: 3 })
    expect(parseFileLink("src/a.ts#L42", folder)).toStrictEqual({ path: "src/a.ts", line: 42 })
    expect(parseFileLink("src/a.ts#L42-L50", folder)).toStrictEqual({ path: "src/a.ts", line: 42 })
    expect(parseFileLink("/home/me/project/src/a.ts:5", folder)).toStrictEqual({ path: "src/a.ts", line: 5 })
  })

  test("opens a file whose anchor is not a line at its top", () => {
    expect(parseFileLink("docs/guide.md#install", folder)).toStrictEqual({ path: "docs/guide.md", line: null })
  })

  test("refuses web and other scheme links", () => {
    for (const href of ["https://example.com/a.ts", "http://localhost:3000", "mailto:me@example.com", "vscode:open"]) {
      expect(parseFileLink(href, folder)).toBeNull()
    }
  })

  test("refuses anchors and empty targets", () => {
    expect(parseFileLink("#section", folder)).toBeNull()
    expect(parseFileLink("", folder)).toBeNull()
    expect(parseFileLink("./", folder)).toBeNull()
    expect(parseFileLink(folder, folder)).toBeNull()
  })

  test("refuses folders", () => {
    expect(parseFileLink("src/", folder)).toBeNull()
    expect(parseFileLink("/home/me/project/src/", folder)).toBeNull()
    expect(parseFileLink("file:///home/me/project/src/", folder)).toBeNull()
  })

  test("opens a file URL on this machine but refuses one on another host", () => {
    expect(parseFileLink("file://localhost/home/me/project/src/a.ts", folder)).toStrictEqual({
      path: "src/a.ts",
      line: null,
    })
    expect(parseFileLink("file://server/home/me/project/src/a.ts", folder)).toBeNull()
  })

  test("refuses anything that leaves the thread folder", () => {
    expect(parseFileLink("../secret.txt", folder)).toBeNull()
    expect(parseFileLink("src/../../secret.txt", folder)).toBeNull()
    expect(parseFileLink("/etc/passwd", folder)).toBeNull()
    expect(parseFileLink("/home/me/project-other/a.ts", folder)).toBeNull()
    expect(parseFileLink("file:///etc/passwd", folder)).toBeNull()
    expect(parseFileLink("src/%2E%2E/%2E%2E/secret.txt", folder)).toBeNull()
  })
})
