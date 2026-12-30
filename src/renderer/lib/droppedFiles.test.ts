import { expect, test } from "vitest"
import { pathToken } from "./droppedFiles.ts"

test.each([
  ["/srv/my app", "`/srv/my app`"],
  ['/srv/it\'s "new"', '`/srv/it\'s "new"`'],
  ["/srv/資料 📁/日本語", "`/srv/資料 📁/日本語`"],
  ["/srv/app/", "`/srv/app/`"],
  [String.raw`C:\Users\me\my app`, String.raw`${"`"}C:\Users\me\my app${"`"}`],
  ["/srv/a`b", '"/srv/a`b"'],
  ["/srv/a\nb", String.raw`"/srv/a\nb"`],
])("the path %j is written with clear ends", (path, token) => {
  expect(pathToken(path)).toBe(token)
})
