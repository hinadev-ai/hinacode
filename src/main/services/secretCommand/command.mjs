import { spawn } from "node:child_process"
import { get } from "node:http"
import { constants } from "node:os"
import { Transform } from "node:stream"
import { pipeline } from "node:stream/promises"

const REDACTED = Buffer.from("[redacted]")
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const USAGE = "usage: secret --env VAR[=SECRET] [--env VAR[=SECRET] ...] -- command [args ...]"
const FAILED = 125
const NOT_EXECUTABLE = 126
const NOT_FOUND = 127

class SecretCommandError extends Error {}

export const parseArgs = (args) => {
  const env = []
  let at = 0
  while (args[at] === "--env") {
    const [variable, ...rest] = (args[at + 1] ?? "").split("=")
    const secret = rest.length === 0 ? variable : rest.join("=")
    if (!ENV_NAME.test(variable)) {
      throw new SecretCommandError(
        `"${variable}" is not a variable name. Use --env VAR=${secret || "SECRET"}. ${USAGE}`,
      )
    }
    if (secret === "") throw new SecretCommandError(USAGE)
    env.push({ variable, secret })
    at += 2
  }
  const command = args.slice(at + 1)
  if (env.length === 0 || args[at] !== "--" || command.length === 0) throw new SecretCommandError(USAGE)
  return { env, command }
}

export const redact = (secrets) => {
  const values = secrets
    .filter((secret) => secret !== "")
    .map((secret) => Buffer.from(secret))
    .toSorted((a, b) => b.length - a.length)
  let held = Buffer.alloc(0)

  const nextMatch = (data, from) => {
    let found
    for (const value of values) {
      const at = data.indexOf(value, from)
      if (at !== -1 && (found === undefined || at < found.at)) found = { at, end: at + value.length }
    }
    return found
  }

  const partialMatchLength = (data) => {
    const longest = Math.min(data.length, Math.max(0, ...values.map((value) => value.length - 1)))
    for (let length = longest; length > 0; length--) {
      const tail = data.subarray(data.length - length)
      if (values.some((value) => value.length > length && value.subarray(0, length).equals(tail))) return length
    }
    return 0
  }

  const redactInto = (stream, data, isEnd) => {
    const settled = data.length - (isEnd ? 0 : partialMatchLength(data))
    let from = 0
    for (let match = nextMatch(data, 0); match !== undefined && match.at < settled; match = nextMatch(data, from)) {
      stream.push(data.subarray(from, match.at))
      stream.push(REDACTED)
      from = match.end
    }
    const until = Math.max(from, settled)
    stream.push(data.subarray(from, until))
    return Buffer.from(data.subarray(until))
  }

  return new Transform({
    transform(chunk, _encoding, done) {
      held = redactInto(this, Buffer.concat([held, chunk]), false)
      done()
    },
    flush(done) {
      redactInto(this, held, true)
      done()
    },
  })
}

const unreachable = (error) =>
  new SecretCommandError(
    error.code === "EPERM" || error.code === "EACCES"
      ? "the sandbox blocks the connection to HinaCode. Run this command again outside the sandbox, with network access."
      : `HinaCode did not answer (${error.code ?? error.message}). Secrets are available only while a turn of this thread runs. If this command runs in a sandbox without network access, run it again outside the sandbox.`,
  )

const readSecret = (url, token, name) =>
  new Promise((resolve, reject) => {
    const request = get(
      `${url}/${encodeURIComponent(name)}`,
      { headers: { authorization: `Bearer ${token}` }, agent: false },
      async (response) => {
        try {
          const body = JSON.parse(Buffer.concat(await response.toArray()).toString())
          if (response.statusCode === 200) resolve(body.value)
          else reject(new SecretCommandError(body.error))
        } catch (error) {
          reject(unreachable(error))
        }
      },
    )
    request.on("error", (error) => reject(unreachable(error)))
  })

const run = async (args) => {
  const url = process.env.HINACODE_SECRET_URL
  const token = process.env.HINACODE_SECRET_TOKEN
  delete process.env.HINACODE_SECRET_URL
  delete process.env.HINACODE_SECRET_TOKEN
  delete process.env.ELECTRON_RUN_AS_NODE

  const { env, command } = parseArgs(args)
  const values = {}
  for (const { variable, secret } of env) {
    const value = await readSecret(url, token, secret)
    if (value.includes("\0")) {
      throw new SecretCommandError(`${secret} is binary data, which an environment variable cannot hold.`)
    }
    values[variable] = value
  }

  const [file, ...rest] = command
  const child = spawn(file, rest, { env: { ...process.env, ...values }, stdio: ["inherit", "pipe", "pipe"] })
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill(signal))

  const exited = new Promise((resolve, reject) => {
    child.on("error", (error) => {
      const hint =
        process.platform === "win32" && error.code === "ENOENT" ? ` Run a .cmd program as cmd /c ${file}.` : ""
      const message = `could not run ${file}: ${error.message}.${hint}`
      reject(Object.assign(new SecretCommandError(message), { code: error.code }))
    })
    child.on("exit", (code, signal) => resolve(code ?? 128 + constants.signals[signal]))
  })
  const secrets = Object.values(values)
  const forward = (from, to) => pipeline(from, redact(secrets), to, { end: false }).catch(() => from.destroy())
  const [code] = await Promise.all([
    exited,
    forward(child.stdout, process.stdout),
    forward(child.stderr, process.stderr),
  ])
  return code
}

const runWithSecrets = async (args) => {
  try {
    process.exitCode = await run(args)
  } catch (error) {
    if (!(error instanceof SecretCommandError)) throw error
    process.stderr.write(`secret: ${error.message}\n`)
    process.exitCode = error.code === "ENOENT" ? NOT_FOUND : error.code === "EACCES" ? NOT_EXECUTABLE : FAILED
  }
}

export default runWithSecrets
