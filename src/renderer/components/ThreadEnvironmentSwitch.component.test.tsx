import { Schema } from "effect"
import { expect, test } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import { type HinacodeBridge, RpcMethods } from "../../shared/contract.ts"
import { defaultClientSettings, type Project, type Thread } from "../../shared/domain.ts"
import "../index.css"
import { ThreadEnvironmentSwitch } from "./ComposerControls.tsx"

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
  repository: `acme/${id}`,
  ...extra,
})

const projects = [
  projectOf("single"),
  projectOf("with-sdk", { repositories: ["with-sdk", "sdk"] }),
  projectOf("with-sdk-remote", {
    repository: "acme/with-sdk",
    environmentId: "cloud-1",
    repositories: ["with-sdk", "sdk"],
  }),
]

const bridge: HinacodeBridge = {
  rpc: async (method) => {
    if (method === "projects.list") return { result: projects } as never
    if (method === "environments.list") return { result: [] } as never
    if (method === "clientSettings.get")
      return { result: Schema.encodeSync(RpcMethods["clientSettings.get"].response)(defaultClientSettings) }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

const threadIn = (projectId: string): Thread => ({
  id: `t-${projectId}`,
  projectId,
  worktreeId: null,
  title: "t",
  provider: "claude",
  model: "claude-sonnet-5-5",
  effort: null,
  fastMode: false,
  accessMode: "full",
  accountId: null,
  providerSessionId: null,
  forkedFrom: null,
  sideOf: null,
  parentId: null,
  status: "draft",
  usageLimit: null,
  sortIndex: 0,
  pinnedAt: null,
  settledAt: null,
  snoozedUntil: null,
  queue: [],
  scheduled: [],
  createdBy: "user",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
})

test("offers a boat sandbox for a single-repository project", async () => {
  await render(<ThreadEnvironmentSwitch thread={threadIn("single")} />)
  await userEvent.click(page.getByRole("button"))
  await expect.element(page.getByRole("menuitem", { name: "New boat sandbox…" })).toBeVisible()
})

test("does not offer a boat sandbox that would clone only one of the project's repositories", async () => {
  await render(<ThreadEnvironmentSwitch thread={threadIn("with-sdk")} />)
  await userEvent.click(page.getByRole("button"))
  await expect.element(page.getByRole("menu")).toBeVisible()
  await expect.element(page.getByRole("menuitem", { name: "New boat sandbox…" })).not.toBeInTheDocument()
})
