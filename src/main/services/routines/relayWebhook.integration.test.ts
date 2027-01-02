import { execFileSync } from "node:child_process"
import { createHmac } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { request as httpRequest } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Layer, ManagedRuntime, Stream } from "effect"
import { SqlClient } from "effect/sql"
import { describe, expect, test, vi } from "vitest"
import { type AgentEvent, unlistedModel } from "../../../shared/agent.ts"
import type { RoutineWebhookFilter } from "../../../shared/domain.ts"
import { AntigravityProvider } from "../../agents/antigravity/index.ts"
import { ClaudeProvider } from "../../agents/claude/index.ts"
import { CodexProvider } from "../../agents/codex/index.ts"
import { GrokProvider } from "../../agents/grok/index.ts"
import { MagpieProvider } from "../../agents/magpie/index.ts"
import { MuseProvider } from "../../agents/muse/index.ts"
import { OpencodeProvider } from "../../agents/opencode/index.ts"
import { PiProvider } from "../../agents/pi/index.ts"
import type { AgentProvider } from "../../agents/provider.ts"
import { SakanaProvider } from "../../agents/sakana/index.ts"
import { RemoteAccess } from "../../remote/access.ts"
import { unusedLoopbackPort } from "../../remote/testing.ts"
import { makeTestAppLayer } from "../../testing.ts"
import { AgentRunner } from "../AgentRunner.ts"
import { Routines } from "./Routines.ts"

vi.mock("electron", () => ({
  Notification: EventTarget,
  app: { getPath: () => "", focus: () => {} },
  ipcMain: { handle: () => {} },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  shell: { showItemInFolder: () => undefined },
  safeStorage: { isEncryptionAvailable: () => false },
}))

const HOSTNAME = "desk1234.hinacode.app"
const WAIT = { timeout: 20_000 }

const replyingProvider = (id: AgentProvider["id"]): AgentProvider => ({
  id,
  listModels: Effect.succeed([unlistedModel(`${id}-model`, id)]),
  account: () => Effect.succeed({ type: "signedOut" }),
  planLimits: () => Effect.succeed(null),
  usage: () => Effect.succeed(null),
  listCommands: () => Effect.succeed([]),
  runTurn: (input) =>
    Stream.fromIterable<AgentEvent>([
      { type: "text_delta", text: `Handled: ${input.prompt}` },
      { type: "turn_completed" },
    ]),
  steer: () => Effect.succeed(true),
  interrupt: () => Effect.void,
  respondApproval: () => Effect.succeed(false),
  respondQuestion: () => Effect.succeed(false),
  setAccessMode: () => Effect.void,
})

const providers = Layer.mergeAll(
  Layer.succeed(ClaudeProvider, replyingProvider("claude")),
  Layer.succeed(CodexProvider, replyingProvider("codex")),
  Layer.succeed(MuseProvider, replyingProvider("muse")),
  Layer.succeed(OpencodeProvider, replyingProvider("opencode")),
  Layer.succeed(MagpieProvider, replyingProvider("magpie")),
  Layer.succeed(PiProvider, replyingProvider("pi")),
  Layer.succeed(AntigravityProvider, replyingProvider("antigravity")),
  Layer.succeed(SakanaProvider, replyingProvider("sakana")),
  Layer.succeed(GrokProvider, replyingProvider("grok")),
)

const sign = (secret: string, body: string) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`

const postViaListener = (
  port: number,
  host: string,
  path: string,
  { headers = {}, body = "" }: { headers?: Record<string, string>; body?: string } = {},
) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const request = httpRequest(
      { host: "127.0.0.1", port, path, method: "POST", headers: { ...headers, host }, agent: false },
      (response) => {
        const chunks: Array<Buffer> = []
        response.on("data", (chunk: Buffer) => chunks.push(chunk))
        response.on("end", () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString() }))
      },
    )
    request.on("error", reject)
    request.end(body)
  })

const makeRepo = (dir: string) => {
  const repo = join(dir, "repo")
  mkdirSync(repo)
  execFileSync("git", ["init", "-q", "-b", "main", repo])
  execFileSync("git", [
    "-C",
    repo,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "init",
  ])
  return repo
}

const openApp = async (dir: string) => {
  const remotePort = await unusedLoopbackPort()
  const webhookPort = await unusedLoopbackPort()
  writeFileSync(
    join(dir, "settings.json"),
    JSON.stringify({
      remote: { enabled: true, bindHost: "127.0.0.1", port: remotePort },
      routines: { bindHost: "127.0.0.1", port: webhookPort },
    }),
  )
  const runtime = ManagedRuntime.make(makeTestAppLayer(join(dir, "hinacode.sqlite"), { providers, realRoutines: true }))
  await vi.waitFor(async () => {
    const status = await runtime.runPromise(RemoteAccess.use((access) => access.status))
    const target = await runtime.runPromise(Routines.use((routines) => Effect.sync(() => routines.webhookTarget())))
    expect(status.listening).toBe(true)
    expect(target).toEqual({ host: "127.0.0.1", port: webhookPort })
  }, WAIT)
  await runtime.runPromise(
    RemoteAccess.use((access) => access.report({ relay: { state: "connected", hostname: HOSTNAME } })),
  )
  return { runtime, remotePort, webhookPort }
}
type App = Awaited<ReturnType<typeof openApp>>

const withRelayApp = async (
  test: (context: {
    readonly app: () => App
    readonly projectId: string
    readonly restart: () => Promise<void>
  }) => Promise<void>,
) => {
  const dir = mkdtempSync(join(tmpdir(), "kk-relay-webhook-"))
  const repo = makeRepo(dir)
  let app = await openApp(dir)
  try {
    const projectId = crypto.randomUUID()
    const now = new Date(0).toISOString()
    await app.runtime.runPromise(
      SqlClient.SqlClient.use(
        (sql) =>
          sql`INSERT INTO project ${sql.insert({ id: projectId, name: "hinacode", rootPath: repo, createdAt: now, updatedAt: now })}`,
      ),
    )
    await test({
      app: () => app,
      projectId,
      restart: async () => {
        await app.runtime.dispose()
        app = await openApp(dir)
      },
    })
  } finally {
    await app.runtime.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
}

const createRoutine = ({ runtime }: App, projectId: string, webhookFilter: RoutineWebhookFilter | null = null) =>
  runtime.runPromise(
    Routines.use((routines) =>
      routines.create({
        projectId,
        name: "Fix main CI",
        enabled: true,
        prompt: "Investigate and fix the failed main CI run.",
        provider: "claude",
        model: "claude-model",
        effort: null,
        workspace: "local",
        schedule: null,
        webhookFilter,
      }),
    ),
  )

const newSecret = ({ runtime }: App, _routineId: string) =>
  runtime.runPromise(Routines.use((routines) => routines.rotateWebhookSecret)).then(({ secret }) => secret)

const startedRuns = async ({ runtime }: App, routineId: string) =>
  (await runtime.runPromise(Routines.use((routines) => routines.runs(routineId, 100)))).filter(
    ({ threadId }) => threadId !== null,
  ).length

interface Captured {
  readonly headers: Record<string, string>
  readonly body: string
}

const fromGitHub = (
  secret: string,
  { event = "push", delivery = "delivery-1", body = '{"ref":"refs/heads/main"}' } = {},
) => ({
  headers: {
    "content-type": "application/json",
    "x-github-event": event,
    "x-github-delivery": delivery,
    "x-hub-signature-256": sign(secret, body),
  },
  body,
})

const viaRelay = ({ remotePort }: App, routineId: string, captured: Captured) =>
  postViaListener(remotePort, HOSTNAME, `/hooks/routines/${routineId}`, captured)

describe("a captured GitHub delivery", () => {
  test("starts only the routine it was made for, and only once", () =>
    withRelayApp(async ({ app, projectId }) => {
      const a = await createRoutine(app(), projectId)
      const b = await createRoutine(app(), projectId)
      const captured = fromGitHub(await newSecret(app(), a.id))

      expect((await viaRelay(app(), a.id, captured)).status).toBe(202)
      await viaRelay(app(), a.id, captured)
      await viaRelay(app(), b.id, captured)
      const relabelled = { ...captured, headers: { ...captured.headers, "x-github-delivery": "delivery-2" } }
      await viaRelay(app(), a.id, relabelled)

      expect({ a: await startedRuns(app(), a.id), b: await startedRuns(app(), b.id) }).toEqual({ a: 1, b: 0 })
    }))
})

describe("relay routine webhook forwarding", () => {
  test("forwards /hooks/routines/:id over the relay hostname and spawns a thread on main CI failure", () =>
    withRelayApp(async ({ app, projectId }) => {
      const { runtime, remotePort } = app()
      const routine = await createRoutine(app(), projectId, {
        kind: "github",
        events: ["workflow_run"],
        actions: ["completed"],
        conclusions: ["failure"],
        branches: ["main"],
      })
      const secret = await newSecret(app(), routine.id)
      const webhook = await runtime.runPromise(Routines.use((routines) => routines.webhook(routine.id)))
      expect(webhook.relayUrl).toBe(`https://${HOSTNAME}/hooks/routines/${routine.id}`)

      const path = `/hooks/routines/${routine.id}`
      const payload = JSON.stringify({
        action: "completed",
        repository: { full_name: "hinadev-ai/hinacode" },
        workflow_run: {
          id: 9001,
          name: "CI",
          run_number: 120,
          conclusion: "failure",
          head_branch: "main",
          head_sha: "abc123",
          head_repository: { full_name: "hinadev-ai/hinacode" },
          html_url: "https://github.com/hinadev-ai/hinacode/actions/runs/9001",
        },
      })
      const headers = {
        "content-type": "application/json",
        "x-github-event": "workflow_run",
        "x-github-delivery": "delivery-9001",
        "x-hub-signature-256": sign(secret, payload),
      }

      expect(await postViaListener(remotePort, `127.0.0.1:${remotePort}`, path, { headers, body: payload })).toEqual({
        status: 404,
        body: "",
      })
      expect(await postViaListener(remotePort, "other.hinacode.app", path, { headers, body: payload })).toEqual({
        status: 404,
        body: "",
      })

      const unauth = await postViaListener(remotePort, HOSTNAME, path, {
        headers: { "content-type": "application/json", "x-github-event": "workflow_run" },
        body: payload,
      })
      expect(unauth.status).toBe(401)

      const delivered = await postViaListener(remotePort, `${HOSTNAME.toUpperCase()}:443`, path, {
        headers,
        body: payload,
      })
      expect(delivered.status).toBe(202)
      const parsed = JSON.parse(delivered.body) as { runId: string; threadId: string }
      expect(parsed.threadId).toBeTruthy()

      await vi.waitFor(async () => {
        const transcript = await runtime.runPromise(AgentRunner.use((runner) => runner.transcript(parsed.threadId)))
        expect(transcript.messages.length).toBeGreaterThan(0)
      }, WAIT)
    }))
})
