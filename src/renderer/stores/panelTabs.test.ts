import { describe, expect, test } from "@effect/vitest"
import {
  adjacent,
  close,
  closeOthers,
  closeToRight,
  fileSurface,
  fileSurfaceId,
  forgetFiles,
  keep,
  NO_TABS,
  normalizeThreadTabs,
  open,
  type PanelSurface,
  pullRequestSurface,
  reopen,
  retargetFiles,
  shownSurface,
  type TabMode,
  type ThreadTabs,
} from "./panelTabs.ts"

const ROOT = "/repo"
const file = (path: string, mode: TabMode = "kept", line?: number) => fileSurface({ root: ROOT, path, mode, line })
const idOf = (path: string) => fileSurfaceId(ROOT, path)
const strip = (tabs: ThreadTabs) =>
  tabs.tabs.map(
    (surface) => `${surface.kind === "file" ? surface.path : surface.id}${surface.mode === "preview" ? "*" : ""}`,
  )
const shownPath = (tabs: ThreadTabs) => {
  const shown = shownSurface(tabs, "files")
  return shown?.kind === "file" ? shown.path : undefined
}
const openAll = (...surfaces: ReadonlyArray<PanelSurface>) => surfaces.reduce(open, NO_TABS)

describe("pull request tabs", () => {
  test("open beside file tabs, show in Source control, and reopening one focuses it", () => {
    const first = pullRequestSurface("https://github.com/o/r/pull/1")
    const second = pullRequestSurface("https://github.com/o/r/pull/2")
    const tabs = openAll(file("a"), first, second, first)
    expect(strip(tabs)).toStrictEqual(["a", first.id, second.id])
    expect(shownSurface(tabs, "pullRequests")).toStrictEqual(first)
    expect(shownPath(tabs)).toBe("a")
  })
})

describe("open", () => {
  test("a preview replaces the preview tab in place", () => {
    const tabs = openAll(file("a"), file("b", "preview"), file("c"), file("d", "preview"))
    expect(strip(tabs)).toStrictEqual(["a", "d*", "c"])
    expect(shownPath(tabs)).toBe("d")
  })

  test("a kept file is appended beside the preview tab", () => {
    expect(strip(openAll(file("a", "preview"), file("b")))).toStrictEqual(["a*", "b"])
  })

  test("an open file is selected again instead of opened twice, with the new line to reveal", () => {
    const tabs = openAll(file("a"), file("b"), file("a", "preview", 42))
    expect(strip(tabs)).toStrictEqual(["a", "b"])
    expect(shownPath(tabs)).toBe("a")
    expect(tabs.tabs[0]).toMatchObject({ revealLine: 42 })
  })

  test("opening a previewed file as kept keeps its tab", () => {
    expect(strip(openAll(file("a", "preview"), file("a")))).toStrictEqual(["a"])
  })

  test("reopening a file keeps its rendered or source choice", () => {
    const source = { ...file("a.md"), view: "source" as const }
    expect(openAll(source, file("a.md", "kept", 3)).tabs[0]).toMatchObject({ view: "source", revealLine: 3 })
  })

  test("the same path in two roots opens two tabs", () => {
    const tabs = openAll(file("a"), fileSurface({ root: "/other", path: "a", mode: "kept" }))
    expect(tabs.tabs).toHaveLength(2)
  })
})

test("keep turns the preview tab into a kept tab, so the next preview opens beside it", () => {
  const kept = keep(openAll(file("a", "preview")), idOf("a"))
  expect(strip(open(kept, file("b", "preview")))).toStrictEqual(["a", "b*"])
})

describe("close", () => {
  const abc = openAll(file("a"), file("b"), file("c"))

  test("closing the shown tab shows the one to its right", () => {
    expect(shownPath(close(open(abc, file("b")), [idOf("b")]))).toBe("c")
  })

  test("closing the last shown tab shows the one to its left", () => {
    expect(shownPath(close(abc, [idOf("c")]))).toBe("b")
  })

  test("closing a hidden tab keeps the shown one", () => {
    expect(shownPath(close(abc, [idOf("a")]))).toBe("c")
  })

  test("closing every tab leaves the host with nothing shown", () => {
    expect(
      shownSurface(
        close(
          abc,
          abc.tabs.map((surface) => surface.id),
        ),
        "files",
      ),
    ).toBeUndefined()
  })

  test("close others and close to the right", () => {
    expect(strip(closeOthers(abc, idOf("b")))).toStrictEqual(["b"])
    expect(shownPath(closeOthers(abc, idOf("b")))).toBe("b")
    expect(strip(closeToRight(abc, idOf("a")))).toStrictEqual(["a"])
    expect(shownPath(closeToRight(abc, idOf("a")))).toBe("a")
  })

  test("reopen brings back the last closed tab as kept, newest first", () => {
    const closed = close(close(openAll(file("a"), file("b", "preview", 9), file("c")), [idOf("b")]), [idOf("c")])
    const first = reopen(closed)
    expect(strip(first.tabs)).toStrictEqual(["a", "c"])
    const second = reopen(first.tabs)
    expect(strip(second.tabs)).toStrictEqual(["a", "c", "b"])
    expect(second.reopened).toMatchObject({ mode: "kept", revealLine: null })
    expect(reopen(second.tabs).reopened).toBeNull()
  })
})

describe("files changing on disk", () => {
  test("a renamed folder takes its tabs along, still shown", () => {
    const tabs = retargetFiles(openAll(file("src/a"), file("src/b"), file("c")), ROOT, "src", "lib")
    expect(strip(tabs)).toStrictEqual(["lib/a", "lib/b", "c"])
    expect(shownPath(open(tabs, file("lib/b")))).toBe("lib/b")
    expect(shownPath(retargetFiles(openAll(file("c"), file("src/a")), ROOT, "src", "lib"))).toBe("lib/a")
  })

  test("a closed tab of a renamed file reopens at the new path", () => {
    const tabs = retargetFiles(close(openAll(file("a"), file("b")), [idOf("a")]), ROOT, "a", "z")
    expect(reopen(tabs).reopened).toMatchObject({ path: "z", id: idOf("z") })
  })

  test("a deleted file's tab closes and cannot be reopened", () => {
    const tabs = forgetFiles(close(openAll(file("a"), file("b")), [idOf("a")]), ROOT, "a")
    expect(strip(tabs)).toStrictEqual(["b"])
    expect(reopen(tabs).reopened).toBeNull()
  })
})

test("adjacent wraps around the strip", () => {
  const tabs = openAll(file("a"), file("b"))
  expect(adjacent(tabs, idOf("b"), 1)?.id).toBe(idOf("a"))
  expect(adjacent(tabs, idOf("a"), -1)?.id).toBe(idOf("b"))
  expect(adjacent(NO_TABS, undefined, 1)).toBeUndefined()
})

describe("normalizeThreadTabs", () => {
  test("drops broken and repeated tabs and keeps one preview, the selected one", () => {
    const stored = JSON.parse(
      JSON.stringify({
        tabs: [file("a", "preview"), { kind: "pull-request", id: "x" }, file("b", "preview", 4), file("a")],
        selected: { files: idOf("b"), git: idOf("a") },
        closed: [file("z"), "junk"],
      }),
    )
    const tabs = normalizeThreadTabs(stored)
    expect(strip(tabs)).toStrictEqual(["a", "b*"])
    expect(tabs.selected).toStrictEqual({ files: idOf("b") })
    expect(tabs.tabs[1]).toMatchObject({ revealLine: null })
    expect(strip({ ...tabs, tabs: tabs.closed })).toStrictEqual(["z"])
  })

  test("a host whose stored selection is gone shows its first tab", () => {
    const stored = JSON.parse(JSON.stringify({ tabs: [file("a"), file("b")], selected: { files: "gone" } }))
    expect(normalizeThreadTabs(stored).selected).toStrictEqual({ files: idOf("a") })
  })

  test("anything that is not a stored thread becomes no tabs", () => {
    expect(normalizeThreadTabs("nope")).toStrictEqual(NO_TABS)
    expect(normalizeThreadTabs({ tabs: "nope", selected: null })).toStrictEqual(NO_TABS)
  })
})
