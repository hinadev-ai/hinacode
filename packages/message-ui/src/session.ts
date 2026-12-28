import variant from "@jitl/quickjs-singlefile-mjs-release-sync"
import { newQuickJSWASMModuleFromVariant, newVariant, type QuickJSHandle } from "quickjs-emscripten-core"
import { compile } from "./compile.ts"
import { type UiEvent, type UiView, validate } from "./elements.ts"
import { readableReply } from "./replyText.ts"
import { RUNTIME } from "./runtime.ts"

export interface UiState {
  readonly view: UiView
  readonly error: string | null
}

export interface UiReaction extends UiState {
  readonly reply: string | null
}

export interface UiPayload {
  readonly value?: string | number
  readonly checked?: boolean
}

export interface UiSession {
  readonly update: (source: string, options: { readonly complete: boolean }) => UiState
  readonly dispatch: (id: string, event: UiEvent, payload: UiPayload) => UiReaction
  readonly snapshot: () => string
  readonly dispose: () => void
}

const WASM_PAGE_BYTES = 64 * 1024
const MEMORY_BYTES = 64 * 1024 * 1024
const SLICE_MS = 250
const STACK_BYTES = 512 * 1024
const MAX_TREE_CHARS = 1_000_000
const MAX_REPLY_CHARS = 4_000
const MAX_RAW_REPLY_CHARS = 20_000
const MAX_ERROR_CHARS = 300
const MAX_SOURCE_CHARS = 100_000

const formatValue = (kind: string, value: number, locale: string, options: string) => {
  const parsed = JSON.parse(options) as Intl.NumberFormatOptions & Intl.DateTimeFormatOptions
  const wanted = locale === "" ? undefined : locale
  if (kind === "number") return new Intl.NumberFormat(wanted, parsed).format(value)
  const date = new Date(value)
  if (kind === "intl") return new Intl.DateTimeFormat(wanted, parsed).format(date)
  if (kind === "date") return date.toLocaleDateString(wanted, parsed)
  return kind === "time" ? date.toLocaleTimeString(wanted, parsed) : date.toLocaleString(wanted, parsed)
}

const describeError = (dumped: unknown) =>
  typeof dumped === "object" && dumped !== null && "message" in dumped ? String(dumped.message) : String(dumped)

export const createSession = async ({ state }: { readonly state?: string } = {}): Promise<UiSession> => {
  const memory = new WebAssembly.Memory({ initial: 256, maximum: MEMORY_BYTES / WASM_PAGE_BYTES })
  const quickJs = await newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmMemory: memory }))
  const runtime = quickJs.newRuntime()
  const context = runtime.newContext()
  // FIXME: executePendingJobs loses its context pointer when the heap grows during a job, then makes a second context that nothing disposes. A session has only one.
  runtime.newContext = () => context
  let deadline = 0
  let overran = false
  let reply: string | null = null
  let literals: ReadonlySet<string> = new Set()
  let view: UiView = { elements: [], issues: [], size: 0 }
  let dead: string | null = null

  runtime.setMaxStackSize(STACK_BYTES)
  runtime.setInterruptHandler(() => {
    overran ||= performance.now() > deadline
    return overran
  })

  const unwrap = (result: ReturnType<typeof context.evalCode>): QuickJSHandle => {
    if (result.error === undefined) return result.value
    const message = describeError(context.dump(result.error))
    result.error.dispose()
    throw new Error(message)
  }

  const format = context.newFunction("format", (kind, value, locale, options) =>
    context.newString(
      formatValue(
        context.getString(kind),
        context.getNumber(value),
        context.getString(locale),
        context.getString(options),
      ),
    ),
  )
  const receiveReply = context.newFunction("reply", (text) => {
    if (reply !== null) throw new Error("One click can send one reply.")
    const shown = readableReply(
      readableReply(context.getString(text).slice(0, MAX_RAW_REPLY_CHARS)).slice(0, MAX_REPLY_CHARS),
    )
    if (shown === "") throw new Error("reply() needs some text.")
    reply = shown
  })
  context.setProp(context.global, "__format", format)
  context.setProp(context.global, "__reply", receiveReply)
  format.dispose()
  receiveReply.dispose()

  const guarded = <A>(run: () => A, canRunShort = false): A => {
    if (dead !== null) throw new Error(dead)
    deadline = performance.now() + SLICE_MS
    overran = false
    try {
      return run()
    } catch (error) {
      if (overran) throw new Error("The interface took too long to compute, so it was stopped.", { cause: error })
      const message = error instanceof Error ? error.message : String(error)
      if (error instanceof WebAssembly.RuntimeError || (!canRunShort && message.includes("out of memory"))) {
        dead = "The interface used too much memory, so it was stopped."
        throw new Error(dead, { cause: error })
      }
      throw error
    }
  }

  const api = guarded(() => unwrap(context.evalCode(RUNTIME, "runtime.js")))
  const call = (name: string, ...args: ReadonlyArray<QuickJSHandle>) => {
    const method = context.getProp(api, name)
    const result = context.callFunction(method, context.undefined, ...args)
    method.dispose()
    for (const arg of args) arg.dispose()
    return unwrap(result)
  }
  const callText = (name: string) => {
    const result = call(name)
    const text = context.getString(result)
    result.dispose()
    return text
  }
  const settle = () => {
    const jobs = runtime.executePendingJobs()
    if (jobs.error !== undefined) {
      const message = describeError(context.dump(jobs.error))
      jobs.error.dispose()
      throw new Error(message)
    }
  }
  const render = () => {
    const text = callText("render")
    if (text.length > MAX_TREE_CHARS) throw new Error("The interface holds too much data to show.")
    view = validate(JSON.parse(text), literals)
  }

  const attempt = (run: () => void): UiState => {
    try {
      guarded(run)
      return { view, error: null }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { view, error: message.slice(0, MAX_ERROR_CHARS) }
    }
  }

  if (state !== undefined) guarded(() => call("restore", context.newString(state)).dispose())

  let loaded = ""
  let failure: { readonly code: string; readonly error: string } | null = null
  const recover = (undo: "unload" | "rollback") => {
    if (dead === null)
      attempt(() => {
        call(undo).dispose()
        render()
      })
  }
  return {
    update: (source, { complete }) => {
      if (source.length > MAX_SOURCE_CHARS) return { view, error: "The interface is too long to run." }
      const compiled = compile(source, { complete })
      if (!compiled.ok) return { view, error: complete ? compiled.message : null }
      if (compiled.code === loaded) return { view, error: null }
      if (compiled.code === failure?.code) return { view, error: complete ? failure.error : null }
      const before = literals
      literals = compiled.literals
      let swapped = false
      const result = attempt(() => {
        const program = unwrap(
          context.evalCode(`(function (__h, __emit) {"use strict";\n${compiled.code}\n})`, "interface.js"),
        )
        call("load", program).dispose()
        swapped = true
        render()
      })
      if (result.error === null) {
        loaded = compiled.code
        failure = null
      } else {
        failure = { code: compiled.code, error: result.error }
        literals = before
        if (swapped) recover("unload")
      }
      return { view, error: complete ? result.error : null }
    },
    dispatch: (id, event, payload) => {
      reply = null
      failure = null
      const result = attempt(() => {
        call(
          "dispatch",
          context.newString(id),
          context.newString(event),
          context.newString(JSON.stringify(payload)),
        ).dispose()
        settle()
        render()
      })
      if (result.error !== null) recover("rollback")
      return { view, error: result.error, reply: result.error === null ? reply : null }
    },
    snapshot: () => guarded(() => callText("snapshot"), true),
    dispose: () => {
      try {
        api.dispose()
        context.dispose()
        runtime.dispose()
      } catch {
        dead = "The interface has closed."
      }
      dead = "The interface has closed."
    },
  }
}
