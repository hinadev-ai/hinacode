import { expect, test, vi } from "vitest"
import type { Project } from "../../shared/domain.ts"
import { useDrafts } from "../stores/drafts.ts"
import { startThread } from "./startThread.ts"

vi.mock("./rpc.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./rpc.ts")>()),
  callPromise: vi.fn(async (method: string, payload: { projectId?: string }) => {
    if (method === "threads.draft") return { id: `draft-${payload.projectId}`, projectId: payload.projectId }
    if (method === "settings.get") return { defaultWorkspaceMode: "worktree" }
    if (method === "projects.defaultBranch") return "main"
    throw new Error(method)
  }),
}))

const projectOf = (id: string, extra: Partial<Project> = {}): Project => ({
  id,
  name: id,
  rootPath: `/work/${id}`,
  setupScript: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  linearReview: false,
  kind: "folder",
  actions: [],
  repositoryFolders: [],
  ignoredRepositories: [],
  ...extra,
})

const navigate = vi.fn(async () => {}) as never

test("a remembered worktree starts from the project's default branch", async () => {
  await startThread(projectOf("single"), navigate)
  expect(useDrafts.getState().byThreadId["draft-single"]?.workspace).toEqual({ mode: "worktree", ref: "main" })
})

test("a remembered worktree in a project of repositories leaves the base to each repository", async () => {
  await startThread(projectOf("acme", { repositories: ["web", "api"] }), navigate)
  expect(useDrafts.getState().byThreadId["draft-acme"]?.workspace).toEqual({ mode: "worktree", ref: "" })
})
