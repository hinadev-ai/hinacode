import { describe, expect, test } from "@effect/vitest"
import { afterEach, vi } from "vitest"
import type { FsEntry } from "../../shared/domain.ts"
import {
  afterDelete,
  afterMove,
  afterRename,
  canMoveInto,
  dropFolderOf,
  emptyTree,
  type ExplorerTree,
  flattenTree,
  isMissing,
  type Naming,
  parentOf,
  type TreeRow,
  useExplorer,
} from "./explorer.ts"

const dir = (path: string): FsEntry => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  kind: "dir",
  ignored: false,
  gitStatus: null,
})
const file = (path: string): FsEntry => ({ ...dir(path), kind: "file" })

const children = {
  "": [dir("src"), dir("docs"), file("README.md")],
  src: [dir("src/main"), file("src/index.ts")],
  "src/main": [file("src/main/app.ts")],
  docs: [file("docs/arch.md")],
}

const label = (row: TreeRow) => (row.kind === "entry" ? row.entry.path : `new ${row.entryKind} in "${row.parent}"`)

const visible = (expanded: ReadonlyArray<string>, naming: Naming | null = null) =>
  flattenTree({ expanded: new Set(expanded), children, naming }).map((row) => [label(row), row.depth])

describe("flattenTree", () => {
  test("shows only the root's entries when nothing is expanded", () => {
    expect(visible([])).toStrictEqual([
      ["src", 0],
      ["docs", 0],
      ["README.md", 0],
    ])
  })

  test("nests expanded folders under their parent, one level deeper each", () => {
    expect(visible(["src", "src/main"])).toStrictEqual([
      ["src", 0],
      ["src/main", 1],
      ["src/main/app.ts", 2],
      ["src/index.ts", 1],
      ["docs", 0],
      ["README.md", 0],
    ])
  })

  test("hides an expanded folder's entries while an ancestor is collapsed", () => {
    expect(visible(["src/main", "docs"])).toStrictEqual([
      ["src", 0],
      ["docs", 0],
      ["docs/arch.md", 1],
      ["README.md", 0],
    ])
  })

  test("shows an expanded folder that is not listed yet as empty", () => {
    expect(flattenTree({ expanded: new Set(["src"]), children: { "": children[""] }, naming: null })).toHaveLength(3)
  })

  test("numbers each row among its siblings", () => {
    const rows = flattenTree({ expanded: new Set(["src"]), children, naming: null })
    expect(rows.map((row) => (row.kind === "entry" ? [row.setSize, row.posInSet] : null))).toStrictEqual([
      [3, 1],
      [2, 1],
      [2, 2],
      [3, 2],
      [3, 3],
    ])
  })

  test("puts the name field for a new entry first in its folder, one level below it", () => {
    expect(visible(["src"], { kind: "create", parent: "src", entryKind: "file" })).toStrictEqual([
      ["src", 0],
      ['new file in "src"', 1],
      ["src/main", 1],
      ["src/index.ts", 1],
      ["docs", 0],
      ["README.md", 0],
    ])
    expect(visible([], { kind: "create", parent: "", entryKind: "dir" })[0]).toStrictEqual(['new dir in ""', 0])
  })

  test("keeps a renamed entry's row in place", () => {
    expect(visible([], { kind: "rename", path: "docs" })).toStrictEqual(visible([]))
  })
})

describe("isMissing", () => {
  test("is true when the listing of the file's folder does not hold it", () => {
    expect(isMissing({ children }, "src/main/gone.ts")).toBe(true)
    expect(isMissing({ children }, "src/main/app.ts")).toBe(false)
  })

  test("is true when a listed ancestor no longer holds the folder", () => {
    expect(isMissing({ children }, "lib/util/a.ts")).toBe(true)
  })

  test("is unknown, so false, while the folder is not listed", () => {
    expect(isMissing({ children: { "": [dir("src")] } }, "src/index.ts")).toBe(false)
  })
})

describe("parentOf", () => {
  test("is the folder above, or the root", () => {
    expect(parentOf("src/main/app.ts")).toBe("src/main")
    expect(parentOf("README.md")).toBe("")
  })
})

const listed: ExplorerTree = {
  ...emptyTree,
  expanded: new Set(["src", "src/main", "srcs"]),
  children,
  selected: "src/main/app.ts",
  unsaved: { "src/main/app.ts": "base", "README.md": "base" },
  naming: { kind: "rename", path: "src" },
}

describe("afterRename", () => {
  test("moves the folder's expanded and selected paths to the new name", () => {
    const tree = afterRename(listed, "src", "lib")
    expect([...tree.expanded]).toStrictEqual(["lib", "lib/main", "srcs"])
    expect(tree.selected).toBe("lib/main/app.ts")
    expect(tree.naming).toBeNull()
  })

  test("drops the listings and unsaved edits under the old name", () => {
    const tree = afterRename(listed, "src", "lib")
    expect(Object.keys(tree.children)).toStrictEqual(["", "docs"])
    expect(tree.unsaved).toStrictEqual({ "README.md": "base" })
  })
})

describe("afterMove", () => {
  test("selects the moved entry and opens the folder it landed in", () => {
    const tree = afterMove(listed, "README.md", "docs/README.md")
    expect(tree.selected).toBe("docs/README.md")
    expect(tree.expanded.has("docs")).toBe(true)
  })

  test("keeps an expanded folder expanded at the new path", () => {
    const tree = afterMove(listed, "src", "docs/src")
    expect([...tree.expanded]).toStrictEqual(["docs/src", "docs/src/main", "srcs", "docs"])
  })

  test("does not expand the root", () => {
    expect(afterMove(listed, "src/main/app.ts", "app.ts").expanded.has("")).toBe(false)
  })
})

const entry = (kind: FsEntry["kind"], path: string): FsEntry => ({ ...dir(path), kind })

describe("dropFolderOf", () => {
  test("targets a folder itself", () => {
    expect(dropFolderOf(entry("dir", "src/main"))).toBe("src/main")
  })

  test("targets the folder that holds a file or a symlink", () => {
    expect(dropFolderOf(entry("file", "src/app.ts"))).toBe("src")
    expect(dropFolderOf(entry("symlink", "src/link"))).toBe("src")
    expect(dropFolderOf(entry("file", "README.md"))).toBe("")
  })
})

describe("canMoveInto", () => {
  test("allows another folder, a sibling that shares a prefix, and the root", () => {
    expect(canMoveInto("src/app.ts", "docs")).toBe(true)
    expect(canMoveInto("src", "srcs")).toBe(true)
    expect(canMoveInto("src/app.ts", "")).toBe(true)
  })

  test("refuses the folder the entry is already in", () => {
    expect(canMoveInto("src/app.ts", "src")).toBe(false)
    expect(canMoveInto("README.md", "")).toBe(false)
  })

  test("refuses the entry itself and anything inside it", () => {
    expect(canMoveInto("src", "src")).toBe(false)
    expect(canMoveInto("src", "src/main")).toBe(false)
  })
})

describe("afterDelete", () => {
  test("selects the deleted file's folder", () => {
    const tree = afterDelete(listed, "src/main/app.ts")
    expect(tree.selected).toBe("src/main")
    expect(tree.unsaved).toStrictEqual({ "README.md": "base" })
  })

  test("forgets everything under a deleted folder but not a sibling sharing its prefix", () => {
    const tree = afterDelete(listed, "src")
    expect([...tree.expanded]).toStrictEqual(["srcs"])
    expect(Object.keys(tree.children)).toStrictEqual(["", "docs"])
    expect(tree.selected).toBeNull()
  })

  test("keeps the selection outside the deleted entry", () => {
    expect(afterDelete({ ...listed, selected: "README.md" }, "docs").selected).toBe("README.md")
  })
})

describe("explorer store", () => {
  const ROOT = "/code/demo"
  const calls: Array<string> = []

  const serve = (handle: (method: string, payload: { path?: string }) => unknown) =>
    vi.stubGlobal("window", {
      hinacode: {
        rpc: async (method: string, payload: { path?: string }) => {
          calls.push(method)
          try {
            return { result: handle(method, payload) }
          } catch (cause) {
            return { error: { tag: "FsError", message: String(cause) } }
          }
        },
      },
    })

  afterEach(() => {
    calls.length = 0
    useExplorer.setState({ byRoot: {} })
    vi.unstubAllGlobals()
  })

  test("refuses to rename a file with unsaved edits and leaves it on disk", async () => {
    serve(() => undefined)
    useExplorer.getState().setUnsaved(ROOT, "src/a.ts", "base")

    await expect(useExplorer.getState().rename(ROOT, "src/a.ts", "b.ts")).rejects.toThrow(
      "Save your changes to a.ts before renaming it.",
    )

    expect(calls).toStrictEqual([])
    expect(useExplorer.getState().byRoot[ROOT]?.unsaved).toStrictEqual({ "src/a.ts": "base" })
  })

  test("refuses to rename a folder holding unsaved edits", async () => {
    serve(() => undefined)
    useExplorer.getState().setUnsaved(ROOT, "src/main/app.ts", "base")

    await expect(useExplorer.getState().rename(ROOT, "src", "lib")).rejects.toThrow(
      "Save your changes to src before renaming it.",
    )
    expect(calls).toStrictEqual([])
  })

  test("a folder that no longer lists marks the files under it missing and is no longer expanded", async () => {
    serve((_method, payload) => {
      if (payload.path === "") return [dir("src")]
      throw new Error("ENOENT")
    })
    await useExplorer.getState().load(ROOT, "")
    useExplorer.getState().expand(ROOT, "src")

    await useExplorer.getState().load(ROOT, "src")

    const tree = useExplorer.getState().byRoot[ROOT]!
    expect(isMissing(tree, "src/a.ts")).toBe(true)
    expect(tree.expanded.has("src")).toBe(false)
  })
})
