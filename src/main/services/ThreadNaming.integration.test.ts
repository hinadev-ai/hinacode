import { execFileSync, spawnSync } from "node:child_process"
import * as SourceControl from "./SourceControl.ts"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { NodeServices } from "@effect/platform-node"
import { Deferred, Effect, Layer, PubSub, Stream } from "effect"
import { vi } from "vitest"
import type { AgentEvent } from "../../shared/agent.ts"
import type { PushEvent } from "../../shared/contract.ts"
import type { CheckoutTarget, Message } from "../../shared/domain.ts"
import { ClaudeProvider } from "../agents/claude/index.ts"
import { CodexProvider } from "../agents/codex/index.ts"
import { MuseProvider } from "../agents/muse/index.ts"
import { OpencodeProvider } from "../agents/opencode/index.ts"
import { PiProvider } from "../agents/pi/index.ts"
import { AntigravityProvider } from "../agents/antigravity/index.ts"
import { SakanaProvider } from "../agents/sakana/index.ts"
import { GrokProvider } from "../agents/grok/index.ts"
import { MagpieProvider } from "../agents/magpie/index.ts"
import type { AgentProvider } from "../agents/provider.ts"
import * as Db from "../db/client.ts"
import { McpCredentials, layer as credentialsLayer } from "../mcp/credentials.ts"
import * as AgentAccounts from "./AgentAccounts.ts"
import * as AgentRunner from "./AgentRunner.ts"
import { Events } from "./Events.ts"
import * as Git from "./Git.ts"
import * as GitHub from "./GitHub.ts"
import * as Attachments from "./Attachments.ts"
import * as Messages from "./Messages.ts"
import * as Projects from "./Projects.ts"
import * as PullRequests from "./PullRequests.ts"
import * as RemoteServices from "./remoteServices/RemoteServices.ts"
import * as Secrets from "./Secrets.ts"
import * as ThreadSecrets from "./ThreadSecrets.ts"
import * as Settings from "./Settings.ts"
import * as Terminals from "./Terminals.ts"
import * as Scratch from "./Scratch.ts"
import * as ThreadNaming from "./ThreadNaming.ts"
import * as Threads from "./Threads.ts"
import * as Worktrees from "./Worktrees.ts"

const prompts = vi.hoisted((): Array<string> => [])
const systemPrompts = vi.hoisted((): Array<string> => [])

vi.mock("@anthropic-ai/claude-agent-sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@anthropic-ai/claude-agent-sdk")>()),
  query: async function* ({ prompt, options }: { prompt: string; options: { systemPrompt: string } }) {
    prompts.push(prompt)
    systemPrompts.push(options.systemPrompt)
    if (prompt.startsWith("/")) {
      yield { type: "result", subtype: "success", result: "Command completed", local_command: "code_review" }
      return
    }
    if (prompt.includes("rate limited")) {
      yield { type: "result", subtype: "success", is_error: true, result: "API Error: Rate limit reached" }
      return
    }
    yield {
      type: "result",
      subtype: "success",
      structured_output: { title: "Review login", branch: "feat/Review Login" },
    }
  },
}))

vi.mock("../agents/binary.ts", async () => {
  const { succeed } = await import("effect/Effect")
  return { installedBinary: (_provider: string, name: string) => succeed(name) }
})

const git = (cwd: string, ...args: Array<string>) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()

const commit = (cwd: string, message: string) =>
  git(cwd, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", message)

const provider = (id: AgentProvider["id"]): AgentProvider => ({
  id,
  listModels: Effect.succeed([]),
  account: () => Effect.succeed({ type: "signedOut" }),
  planLimits: () => Effect.succeed(null),
  usage: () => Effect.succeed(null),
  listCommands: () => Effect.succeed([]),
  runTurn: () => Stream.fromIterable<AgentEvent>([{ type: "turn_completed" }]),
  steer: () => Effect.succeed(true),
  interrupt: () => Effect.void,
  respondApproval: () => Effect.succeed(false),
  respondQuestion: () => Effect.succeed(true),
  setAccessMode: () => Effect.void,
})

const heads: Record<string, GitHub.PullRequestHead> = {
  "7": {
    url: "https://github.com/acme/repo/pull/7",
    number: 7,
    headRefName: "feature/login",
    baseRefName: "main",
    isCrossRepository: false,
  },
  "8": {
    url: "https://github.com/acme/repo/pull/8",
    number: 8,
    headRefName: "fork-work",
    baseRefName: "main",
    isCrossRepository: true,
  },
}

const github = Layer.effect(
  GitHub.GitHub,
  Effect.gen(function* () {
    const real = yield* GitHub.GitHub
    return GitHub.GitHub.of({
      ...real,
      pullRequestHead: (_cwd, selector) => Effect.succeed(heads[selector]!),
      repository: () => Effect.succeed({ owner: "acme", name: "repo" }),
    })
  }),
).pipe(Layer.provide(GitHub.layer.pipe(Layer.provide(Layer.succeed(Events, { publish: () => Effect.void })))))

const observedNaming = (named: Deferred.Deferred<void>) =>
  Layer.effect(
    ThreadNaming.ThreadNaming,
    Effect.gen(function* () {
      const naming = yield* ThreadNaming.ThreadNaming
      return ThreadNaming.ThreadNaming.of({
        nameFromPrompt: (...args: Parameters<typeof naming.nameFromPrompt>) =>
          naming.nameFromPrompt(...args).pipe(Effect.ensuring(Deferred.succeed(named, undefined))),
        regenerateTitle: naming.regenerateTitle,
      })
    }),
  ).pipe(Layer.provide(ThreadNaming.layer))

const makeLayer = (dbPath: string, pushes: PubSub.PubSub<PushEvent>, named: Deferred.Deferred<void>) => {
  const domain = Layer.mergeAll(
    Threads.layer.pipe(
      Layer.provideMerge(Scratch.layer(join(dirname(dbPath), "scratch"))),
      Layer.provideMerge(ThreadSecrets.layer.pipe(Layer.provideMerge(Secrets.layer), Layer.provide(Secrets.noKeyring))),
      Layer.provideMerge(Terminals.layer),
      Layer.provideMerge(Worktrees.layer),
      Layer.provideMerge(Projects.layer),
      Layer.provideMerge(AgentAccounts.layer),
      Layer.provideMerge(Settings.layer(dirname(dbPath))),
    ),
    Messages.layer,
    Attachments.layer(join(dirname(dbPath), "attachments")),
    credentialsLayer,
    RemoteServices.layer.pipe(Layer.provide(Secrets.layer), Layer.provide(Secrets.noKeyring)),
  )
  return AgentRunner.layer.pipe(
    Layer.provideMerge(observedNaming(named).pipe(Layer.provide(domain))),
    Layer.provideMerge(PullRequests.layer.pipe(Layer.provide(domain))),
    Layer.provideMerge(domain),
    Layer.provideMerge(SourceControl.layer),
    Layer.provideMerge(
      Layer.mergeAll(
        Git.layer,
        github,
        Layer.succeed(ClaudeProvider, provider("claude")),
        Layer.succeed(CodexProvider, provider("codex")),
        Layer.succeed(MuseProvider, provider("muse")),
        Layer.succeed(OpencodeProvider, provider("opencode")),
        Layer.succeed(MagpieProvider, provider("magpie")),
        Layer.succeed(PiProvider, provider("pi")),
        Layer.succeed(AntigravityProvider, provider("antigravity")),
        Layer.succeed(SakanaProvider, provider("sakana")),
        Layer.succeed(GrokProvider, provider("grok")),
        Layer.succeed(Events, { publish: (event) => Effect.asVoid(PubSub.publish(pushes, event)) }),
      ),
    ),
    Layer.provideMerge(Db.layer(dbPath)),
    Layer.provide(NodeServices.layer),
  )
}

const makeRepo = (dir: string) => {
  const root = join(dir, "repo")
  const origin = join(dir, "origin.git")
  execFileSync("git", ["init", "-q", "-b", "main", root])
  execFileSync("git", ["init", "-q", "--bare", origin])
  commit(root, "init")
  git(root, "remote", "add", "origin", origin)
  git(root, "push", "-q", "origin", "main")
  git(root, "switch", "-q", "-c", "feature/login")
  commit(root, "fix login")
  git(root, "push", "-q", "origin", "feature/login")
  git(root, "switch", "-q", "-c", "fork-work", "main")
  commit(root, "fork change")
  git(root, "push", "-q", "origin", "fork-work:refs/pull/8/head")
  git(root, "switch", "-q", "main")
  git(root, "branch", "-q", "-D", "feature/login", "fork-work")
  git(root, "update-ref", "-d", "refs/remotes/origin/feature/login")
  return root
}

const inspect = (threadId: string) =>
  Effect.gen(function* () {
    const thread = yield* Threads.Threads.use((threads) => threads.get(threadId))
    const worktree = yield* Worktrees.Worktrees.use((worktrees) => worktrees.get(thread.worktreeId!))
    const upstream = spawnSync("git", ["-C", worktree.path, "rev-parse", "--abbrev-ref", "@{upstream}"], {
      encoding: "utf8",
    })
    const push = spawnSync("git", ["-C", worktree.path, "-c", "push.default=simple", "push", "--dry-run"], {
      encoding: "utf8",
    })
    return {
      title: thread.title,
      branch: git(worktree.path, "branch", "--show-current"),
      recordedBranch: worktree.branch,
      upstream: upstream.status === 0 ? upstream.stdout.trim() : null,
      pushSucceeds: push.status === 0,
    }
  })

const nameAfter = <E>(
  act: (
    threadId: string,
  ) => Effect.Effect<
    void,
    E,
    AgentRunner.AgentRunner | Threads.Threads | PullRequests.PullRequests | Settings.Settings
  >,
) =>
  Effect.gen(function* () {
    const dir = yield* Effect.acquireRelease(
      // FIXME: macOS links the temp dir through /private, and git reports resolved worktree paths
      Effect.sync(() => realpathSync(mkdtempSync(join(tmpdir(), "kk-naming-test-")))),
      (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
    )
    const root = makeRepo(dir)
    const pushes = yield* PubSub.unbounded<PushEvent>()
    const named = yield* Deferred.make<void>()
    return yield* Effect.gen(function* () {
      const updates = yield* PubSub.subscribe(pushes)
      yield* McpCredentials.use((credentials) => credentials.listening("http://127.0.0.1:1/mcp"))
      const project = yield* Projects.Projects.use((projects) =>
        projects.create({ name: "repo", rootPath: root, setupScript: null }),
      )
      const thread = yield* Threads.Threads.use((threads) =>
        threads.create({ projectId: project.id, title: "t", provider: "claude", model: "claude-sonnet-5-5" }),
      )
      yield* act(thread.id)
      yield* Deferred.await(named)
      while (true) {
        const event = yield* PubSub.take(updates)
        if (event.type === "worktree.updated" && event.worktree.status === "ready") break
      }
      return yield* inspect(thread.id)
    }).pipe(Effect.scoped, Effect.provide(makeLayer(join(dir, "hinacode.sqlite"), pushes, named)))
  }).pipe(Effect.scoped)

const PROMPT = "Review this pull request"

const send = (threadId: string, target?: CheckoutTarget) =>
  AgentRunner.AgentRunner.use((runner) =>
    runner.send(threadId, PROMPT, [], { workspace: target && { mode: "worktree", target } }),
  )

describe("naming a thread from its first message", () => {
  it.live("keeps a same-repository pull request's branch and upstream, so a plain push still updates it", () =>
    Effect.gen(function* () {
      const named = yield* nameAfter((threadId) => send(threadId, { _tag: "pullRequest", selector: "7" }))
      expect(named).toStrictEqual({
        title: "Review login",
        branch: "feature/login",
        recordedBranch: "feature/login",
        upstream: "origin/feature/login",
        pushSucceeds: true,
      })
    }),
  )

  it.live("keeps a fork's pull request on its hinacode/pr-<number> branch", () =>
    Effect.gen(function* () {
      const named = yield* nameAfter((threadId) => send(threadId, { _tag: "pullRequest", selector: "8" }))
      expect({ title: named.title, branch: named.branch, recordedBranch: named.recordedBranch }).toStrictEqual({
        title: "Review login",
        branch: "hinacode/pr-8",
        recordedBranch: "hinacode/pr-8",
      })
    }),
  )

  it.live("keeps the pull request's branch when the first message is resent after the checkout was attached", () =>
    Effect.gen(function* () {
      const named = yield* nameAfter((threadId) =>
        Effect.gen(function* () {
          const { pullRequestUrl } = yield* Threads.Threads.use((threads) =>
            threads.prepareWorkspace(threadId, { mode: "worktree", target: { _tag: "pullRequest", selector: "7" } }),
          )
          yield* PullRequests.PullRequests.use((pullRequests) => pullRequests.link(threadId, pullRequestUrl!))
          yield* send(threadId)
        }),
      )
      expect(named).toStrictEqual({
        title: "Review login",
        branch: "feature/login",
        recordedBranch: "feature/login",
        upstream: "origin/feature/login",
        pushSucceeds: true,
      })
    }),
  )

  it.live("renames a branch created for the new task to the branch the model suggests", () =>
    Effect.gen(function* () {
      const named = yield* nameAfter((threadId) => send(threadId, { _tag: "branch", ref: "main" }))
      expect({ title: named.title, branch: named.branch, recordedBranch: named.recordedBranch }).toStrictEqual({
        title: "Review login",
        branch: "feat/review-login",
        recordedBranch: "feat/review-login",
      })
    }),
  )
})

describe("naming a thread that works in a branch's existing worktree", () => {
  it.live("names the thread and leaves the branch the user picked alone", () =>
    Effect.gen(function* () {
      const named = yield* nameAfter((threadId) =>
        Effect.gen(function* () {
          const { projectId, provider, model } = yield* Threads.Threads.use((threads) => threads.get(threadId))
          yield* Threads.Threads.use((threads) =>
            threads.create({
              projectId,
              title: "holder",
              provider,
              model,
              worktree: { branch: "hinacode/taken", baseRef: "main" },
            }),
          )
          yield* AgentRunner.AgentRunner.use((runner) =>
            runner.send(threadId, PROMPT, [], {
              workspace: { mode: "local", target: { _tag: "branch", ref: "hinacode/taken" } },
            }),
          )
        }),
      )
      expect({ title: named.title, branch: named.branch, recordedBranch: named.recordedBranch }).toStrictEqual({
        title: "Review login",
        branch: "hinacode/taken",
        recordedBranch: "hinacode/taken",
      })
    }),
  )
})

const branchRulesSent = (branchNamingInstructions: string) =>
  Effect.gen(function* () {
    systemPrompts.length = 0
    yield* nameAfter((threadId) =>
      Effect.gen(function* () {
        yield* Settings.Settings.use((settings) => settings.set({ branchNamingInstructions }))
        yield* send(threadId, { _tag: "branch", ref: "main" })
      }),
    )
    return systemPrompts.at(-1)?.match(/<branch_naming>\n([\s\S]*)\n<\/branch_naming>/)?.[1] ?? null
  })

describe("branch naming rules", () => {
  it.live("asks the model for a hinacode/ branch by default", () =>
    Effect.gen(function* () {
      systemPrompts.length = 0
      yield* nameAfter((threadId) => send(threadId, { _tag: "branch", ref: "main" }))
      expect(systemPrompts.at(-1)).toContain("<branch_naming>\nStart with hinacode/.\n</branch_naming>")
    }),
  )

  it.live("hands the developer's own rules to the model", () =>
    Effect.gen(function* () {
      expect(yield* branchRulesSent("  Start with feat/ for features and fix/ for bug fixes.\n")).toBe(
        "Start with feat/ for features and fix/ for bug fixes.",
      )
    }),
  )

  it.live("sends no branch rules when the developer clears them", () =>
    Effect.gen(function* () {
      expect(yield* branchRulesSent("   ")).toBeNull()
    }),
  )
})

const regenerate = (history: ReadonlyArray<Message>) =>
  Effect.gen(function* () {
    const dir = yield* Effect.acquireRelease(
      Effect.sync(() => realpathSync(mkdtempSync(join(tmpdir(), "kk-regenerate-test-")))),
      (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
    )
    const root = makeRepo(dir)
    const pushes = yield* PubSub.unbounded<PushEvent>()
    const named = yield* Deferred.make<void>()
    return yield* Effect.gen(function* () {
      const project = yield* Projects.Projects.use((projects) =>
        projects.create({ name: "repo", rootPath: root, setupScript: null }),
      )
      const thread = yield* Threads.Threads.use((threads) =>
        threads.create({ projectId: project.id, title: "t", provider: "claude", model: "claude-sonnet-5-5" }),
      )
      for (const message of history) {
        yield* Messages.Messages.use((messages) => messages.insert({ ...message, threadId: thread.id }))
      }
      prompts.length = 0
      const renamed = yield* ThreadNaming.ThreadNaming.use((naming) => naming.regenerateTitle(thread.id))
      return { title: renamed.title, prompts: [...prompts] }
    }).pipe(Effect.provide(makeLayer(join(dir, "hinacode.sqlite"), pushes, named)))
  }).pipe(Effect.scoped)

const message = (id: string, role: Message["role"], text: string): Message => ({
  id,
  threadId: "",
  role,
  parts: [{ type: "text", text }],
  createdAt: `2026-11-06T00:00:0${id}.000Z`,
  completedAt: null,
  usage: null,
  forkPoint: null,
})

describe("regenerating a thread's title", () => {
  it.live("names the thread from every message the developer sent", () =>
    Effect.gen(function* () {
      const result = yield* regenerate([
        message("1", "user", "Fix the login form"),
        message("2", "assistant", "Done"),
        message("3", "user", "Now review the pull request"),
      ])
      expect(result).toStrictEqual({
        title: "Review login",
        prompts: ["<messages>\nFix the login form\n\n---\n\nNow review the pull request\n</messages>"],
      })
    }),
  )

  it.live("keeps the latest messages of a long thread in view", () =>
    Effect.gen(function* () {
      const result = yield* regenerate([
        message("1", "user", "a".repeat(5000)),
        message("2", "user", "Now review the pull request"),
      ])
      expect(result.prompts[0]?.startsWith("<messages>\naaa")).toBe(true)
      expect(result.prompts[0]?.endsWith("Now review the pull request\n</messages>")).toBe(true)
    }),
  )

  it.live("names a thread that starts with a slash command instead of running the command", () =>
    Effect.gen(function* () {
      const result = yield* regenerate([message("1", "user", "/code-review look at PR 640")])
      expect(result.title).toBe("Review login")
    }),
  )

  it.live("reports why Claude Code failed instead of a schema error", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(regenerate([message("1", "user", "rate limited")]))
      expect(error.message).toBe("Failed to name thread: API Error: Rate limit reached")
    }),
  )

  it.live("keeps the title of a thread with nothing sent yet", () =>
    Effect.gen(function* () {
      const result = yield* regenerate([])
      expect(result).toStrictEqual({ title: "t", prompts: [] })
    }),
  )
})
