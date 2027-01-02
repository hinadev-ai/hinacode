import { describe, expect, it } from "@effect/vitest"
import type { ChangedFileStatus } from "../../shared/domain.ts"
import { buildGitIndex, isGitWatchFilename, isIgnoredWatchFilename, isPathIgnored, statusOfPath } from "./Files.ts"

describe("watch filename filtering", () => {
  it.each([
    [".git", "rename"],
    [".git/index.lock", "change"],
    [".git/HEAD", "change"],
    ["node_modules", "change"],
    ["node_modules/pkg/index.js", "rename"],
    ["src/node_modules/x", "rename"],
    [".DS_Store", "rename"],
    ["Thumbs.db", "change"],
    ["4913", "rename"],
    [".file.ts.swp", "change"],
    ["file.ts.swo", "change"],
    ["file.ts.swx", "change"],
    ["file.ts.swn", "change"],
    ["file.ts~", "rename"],
    ["download.part", "change"],
    ["download.crdownload", "change"],
    [".#file.ts", "rename"],
    ["#file.ts#", "change"],
    [".~lock.report.docx#", "rename"],
    ["~$report.docx", "rename"],
  ] as const)("ignores transient or excluded filename %s (%s)", (name, eventType) => {
    expect(isIgnoredWatchFilename(name, eventType)).toBe(true)
  })

  it.each([
    ["src/app.ts", "change"],
    ["README.md", "rename"],
    ["Cargo.lock", "change"],
    ["pnpm-lock.yaml", "change"],
    ["uv.lock", "change"],
    ["data.tmp", "rename"],
    ["node_modules", "rename"],
    [".gitignore", "change"],
    [null, "change"],
    [undefined, "rename"],
  ] as const)("keeps real project filename %s (%s)", (name, eventType) => {
    expect(isIgnoredWatchFilename(name, eventType)).toBe(false)
  })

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
