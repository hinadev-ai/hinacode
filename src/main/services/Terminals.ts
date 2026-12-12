import { randomUUID } from "node:crypto"
import { userInfo } from "node:os"
import * as pty from "node-pty"
import { Context, Effect, Layer, Schema } from "effect"
import type { PushEvent } from "../../shared/contract.ts"
import type { TerminalAttachment, TerminalSession } from "../../shared/domain.ts"
import { type FolderMissingError, NotFoundError, type PersistenceError } from "./errors.ts"
import { Events } from "./Events.ts"
import { registerTerminalPid } from "./Ports.ts"
import { makeProjectEnvironment } from "./projectEnvironment.ts"
import { makeShellIntegration } from "./shellIntegration.ts"
import { ShellMarks } from "./shellMarks.ts"
import { TerminalScrollback } from "./terminalScrollback.ts"
import { makeActiveWorkspace } from "./workspace.ts"

export class TerminalError extends Schema.TaggedError<TerminalError>()("TerminalError", {
  message: Schema.String,
}) {}

const FLUSH_INTERVAL_MS = 16
const FLUSH_SIZE = 256 * 1024
const SCROLLBACK_BYTES = 256 * 1024

export const terminalShell = (platform: NodeJS.Platform, env: NodeJS.ProcessEnv, accountShell: string | null) =>
  platform === "win32"
    ? { file: "powershell.exe", args: ["-NoLogo"] }
    : { file: env["SHELL"] || accountShell || "/bin/sh", args: ["-l"] }

const loginShell = () => {
  try {
    return userInfo().shell
  } catch {
    return null
  }
}

interface Live {
  session: TerminalSession
  readonly pty: pty.IPty
  readonly unregisterPid: () => void
  readonly scrollback: TerminalScrollback
  readonly marks: ShellMarks
  pending: Array<string>
  pendingSize: number
  timer: ReturnType<typeof setTimeout> | undefined
  closing: boolean
}

const quoteForShell = (shell: string, text: string) =>
  shell === "powershell.exe" ? `'${text.replaceAll("'", "''")}'` : `'${text.replaceAll("'", `'\\''`)}'`

const typedLine = (shell: string, line: string) =>
  line.includes("\n") ? `${shell} -c ${quoteForShell(shell, line)}` : line

interface OpenTerminal {
  readonly threadId: string
  readonly cols: number
  readonly rows: number
  readonly command?: { readonly title: string; readonly line: string } | undefined
}

export class Terminals extends Context.Service<
  Terminals,
  {
    readonly open: (
      input: OpenTerminal,
    ) => Effect.Effect<TerminalSession, PersistenceError | NotFoundError | FolderMissingError | TerminalError>
    readonly write: (id: string, data: string) => Effect.Effect<void, NotFoundError>
    readonly resize: (id: string, cols: number, rows: number) => Effect.Effect<void, NotFoundError>
    readonly attach: (id: string, since: number | null) => Effect.Effect<TerminalAttachment, NotFoundError>
    readonly close: (id: string) => Effect.Effect<void>
    readonly list: (threadId: string) => Effect.Effect<ReadonlyArray<TerminalSession>>
    readonly closeThread: (threadId: string) => Effect.Effect<void>
  }
>()("hinacode/Terminals") {}

const make = Effect.gen(function* () {
  const events = yield* Events
  const activeWorkspace = yield* makeActiveWorkspace
  const projectEnvironment = yield* makeProjectEnvironment
  const sessions = new Map<string, Live>()
  const integration = yield* Effect.acquireRelease(Effect.sync(makeShellIntegration), (made) =>
    Effect.sync(made.dispose),
  )

  const publish = (event: PushEvent) => Effect.runFork(events.publish(event))

  const flush = (live: Live) => {
    clearTimeout(live.timer)
    live.timer = undefined
    if (live.pendingSize === 0) return
    const data = live.pending.join("")
    live.pending = []
    live.pendingSize = 0
    publish({ type: "terminal.data", id: live.session.id, offset: live.scrollback.end - data.length, data })
  }

  const buffer = (live: Live, data: string) => {
    if (live.marks.read(data)) {
      live.session = { ...live.session, ...live.marks.state }
      publish({ type: "terminal.updated", session: live.session })
    }
    live.scrollback.append(data)
    live.pending.push(data)
    live.pendingSize += data.length
    if (live.pendingSize >= FLUSH_SIZE) flush(live)
    else live.timer ??= setTimeout(() => flush(live), FLUSH_INTERVAL_MS)
  }

  const end = (live: Live) => {
    live.closing = true
    if (live.session.status === "running") live.pty.kill()
    else sessions.delete(live.session.id)
  }

  const find = (id: string) => {
    const live = sessions.get(id)
    return live && !live.closing ? Effect.succeed(live) : Effect.fail(new NotFoundError({ entity: "terminal", id }))
  }

  const open = ({ threadId, cols, rows, command }: OpenTerminal) =>
    Effect.gen(function* () {
      const { projectId, cwd, rootPath, branch } = yield* activeWorkspace(threadId)
      const variables = yield* projectEnvironment.values(projectId)
      const shell = terminalShell(process.platform, process.env, loginShell())
      const launch = integration.launch(shell, process.env)
      const proc = yield* Effect.try({
        try: () =>
          pty.spawn(launch.file, [...launch.args], {
            name: "xterm-256color",
            cols,
            rows,
            cwd,
            env: {
              ...process.env,
              ...variables,
              TERM: "xterm-256color",
              COLORTERM: "truecolor",
              TERM_PROGRAM: "hinacode",
              HINACODE_ROOT_PATH: rootPath,
              HINACODE_WORKTREE_PATH: cwd,
              ...(branch === null ? {} : { HINACODE_BRANCH: branch }),
              ...launch.env,
            },
          }),
        catch: (cause) => new TerminalError({ message: `Could not start ${shell.file} in ${cwd}: ${String(cause)}` }),
      })
      const live: Live = {
        session: {
          id: randomUUID(),
          threadId,
          cwd,
          cols,
          rows,
          status: "running",
          exitCode: null,
          title: command?.title ?? null,
          command: null,
          lastExitCode: null,
        },
        pty: proc,
        unregisterPid: registerTerminalPid(threadId, () => proc.pid),
        scrollback: new TerminalScrollback(SCROLLBACK_BYTES),
        marks: new ShellMarks(cwd),
        pending: [],
        pendingSize: 0,
        timer: undefined,
        closing: false,
      }
      sessions.set(live.session.id, live)
      proc.onData((data) => buffer(live, data))
      proc.onExit(({ exitCode }) => {
        flush(live)
        live.unregisterPid()
        live.session = { ...live.session, status: "exited", exitCode, command: null }
        if (live.closing) sessions.delete(live.session.id)
        publish({ type: "terminal.exited", id: live.session.id, exitCode })
      })
      if (command) proc.write(`${typedLine(shell.file, command.line)}\r`)
      return live.session
    })

  const write = (id: string, data: string) =>
    Effect.map(find(id), (live) => {
      if (live.session.status === "running") live.pty.write(data)
    })

  const resize = (id: string, cols: number, rows: number) =>
    Effect.map(find(id), (live) => {
      if (live.session.status !== "running") return
      live.pty.resize(cols, rows)
      live.session = { ...live.session, cols, rows }
    })

  const attach = (id: string, since: number | null) =>
    Effect.map(find(id), (live) => ({ session: live.session, ...live.scrollback.from(since ?? 0) }))

  const close = (id: string) =>
    Effect.sync(() => {
      const live = sessions.get(id)
      if (live) end(live)
    })

  const ofThread = (threadId: string) =>
    [...sessions.values()].filter((live) => live.session.threadId === threadId && !live.closing)

  const list = (threadId: string) => Effect.sync(() => ofThread(threadId).map((live) => live.session))

  const closeThread = (threadId: string) => Effect.sync(() => ofThread(threadId).forEach(end))

  yield* Effect.addFinalizer(() => Effect.sync(() => sessions.forEach(end)))

  return Terminals.of({ open, write, resize, attach, close, list, closeThread })
})

export const layer = Layer.effect(Terminals, make)
