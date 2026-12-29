import { describe, expect, it } from "@effect/vitest"
import type { ChangedFileStatus } from "../../shared/domain.ts"
import { buildGitIndex, isGitWatchFilename, isIgnoredWatchFilename, isPathIgnored, statusOfPath } from "./Files.ts"

describe("watch filename filtering", () => {
  it.each([
    ".git",
    ".git/index.lock",
    ".git/HEAD",
    "node_modules",
    "node_modules/pkg/index.js",
    "src/node_modules/x",
    ".DS_Store",
    "Thumbs.db",
    "4913",
    ".file.ts.swp",
    "file.ts.swo",
    "file.ts.swx",
    "file.ts.swn",
    "file.ts~",
    "draft.tmp",
    "download.part",
    "download.crdownload",
    ".#file.ts",
    "#file.ts#",
    ".~lock.report.docx#",
    "~$report.docx",
  ])("ignores transient or excluded filename %s", (name) => {
    expect(isIgnoredWatchFilename(name)).toBe(true)
  })

  it.each(["src/app.ts", "README.md", "Cargo.lock", "pnpm-lock.yaml", "uv.lock", ".gitignore", null, undefined])(
    "keeps real project filename %s",
    (name) => {
      expect(isIgnoredWatchFilename(name)).toBe(false)
    },
  )

  it("identifies .git paths separately so git cache invalidates without emitting fs.changed", () => {
    expect(isGitWatchFilename(".git")).toBe(true)
    expect(isGitWatchFilename(".git/index")).toBe(true)
    expect(isGitWatchFilename(Buffer.from(".git/HEAD"))).toBe(true)
    expect(isGitWatchFilename("src/git.ts")).toBe(false)
    expect(isGitWatchFilename(null)).toBe(false)
  })
})

describe("buildGitIndex", () => {
  it("computes file statuses, folder summaries, and untracked directory propagation", () => {
    const changed = new Map<string, ChangedFileStatus>([
      ["src/a.ts", "modified"],
      ["src/b.ts", "added"],
      ["added-only/x.ts", "added"],
      ["added-only/nested/y.ts", "added"],
      ["deleted-only/gone.ts", "deleted"],
      ["conflicted/a.ts", "added"],
      ["conflicted/b.ts", "conflict"],
      ["untracked/", "untracked"],
    ])
    const index = buildGitIndex(changed, ["debug.log", "node_modules/", "src/gen/node_modules/"])

    expect(statusOfPath("src/a.ts", index)).toBe("modified")
    expect(statusOfPath("src/b.ts", index)).toBe("added")
    expect(statusOfPath("src", index)).toBe("modified")
    expect(statusOfPath("added-only", index)).toBe("added")
    expect(statusOfPath("added-only/nested", index)).toBe("added")
    expect(statusOfPath("deleted-only", index)).toBe("modified")
    expect(statusOfPath("conflicted", index)).toBe("conflict")
    expect(statusOfPath("untracked", index)).toBe("untracked")
    expect(statusOfPath("untracked/deep", index)).toBe("untracked")
    expect(statusOfPath("untracked/deep/file.txt", index)).toBe("untracked")
    expect(statusOfPath("untracked_other", index)).toBeNull()
    expect(statusOfPath("clean.ts", index)).toBeNull()

    expect(isPathIgnored("debug.log", index)).toBe(true)
    expect(isPathIgnored("debug.log/child", index)).toBe(false)
    expect(isPathIgnored("node_modules", index)).toBe(true)
    expect(isPathIgnored("node_modules/pkg/index.js", index)).toBe(true)
    expect(isPathIgnored("node_modules_other/index.js", index)).toBe(false)
    expect(isPathIgnored("src/gen/node_modules/x/y/z.js", index)).toBe(true)
    expect(isPathIgnored("src/a.ts", index)).toBe(false)
  })
})
