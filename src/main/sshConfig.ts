import { execFile } from "node:child_process"
import { appendFile, mkdir, readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

const COMMAND_TIMEOUT_MS = 5_000

const run = (command: string, args: ReadonlyArray<string>, env: NodeJS.ProcessEnv = process.env) =>
  new Promise<string>((resolve) => {
    execFile(command, args, { timeout: COMMAND_TIMEOUT_MS, env }, (error, stdout) => resolve(error ? "" : stdout))
  })

const inHome = (path: string) => (path.startsWith("~/") ? join(homedir(), path.slice(2)) : path)

export const readSshConfig = async (host: string) => {
  const settings = (await run("ssh", ["-G", host])).split("\n").map((line) => {
    const [name = "", ...value] = line.trim().split(" ")
    return { name, value: value.join(" ") }
  })
  const valuesOf = (name: string) => settings.filter((setting) => setting.name === name).map(({ value }) => value)
  const [agent = "SSH_AUTH_SOCK"] = valuesOf("identityagent")
  const [knownHosts = "~/.ssh/known_hosts"] = (valuesOf("userknownhostsfile")[0] ?? "").split(" ").filter(Boolean)
  return {
    agent: agent === "none" ? null : agent === "SSH_AUTH_SOCK" ? (process.env["SSH_AUTH_SOCK"] ?? null) : inHome(agent),
    identityFiles: valuesOf("identityfile").map(inHome),
    knownHosts: inHome(knownHosts),
  }
}
export type SshConfig = Awaited<ReturnType<typeof readSshConfig>>

const PUBLIC_KEY = /^(?:ssh|ecdsa|sk)-\S+ \S+/

export const publicKeyOf = async ({ agent, identityFiles }: SshConfig): Promise<string | null> => {
  const listed = agent === null ? "" : await run("ssh-add", ["-L"], { ...process.env, SSH_AUTH_SOCK: agent })
  const files = identityFiles.map((path) => (path.endsWith(".pub") ? path : `${path}.pub`))
  const saved = await Promise.all(files.map((path) => readFile(path, "utf8").catch(() => "")))
  return [...listed.split("\n"), ...saved].map((key) => key.trim()).find((key) => PUBLIC_KEY.test(key)) ?? null
}

export const pinHostKey = async (
  { knownHosts }: SshConfig,
  { host, port, hostKey }: { readonly host: string; readonly port: number; readonly hostKey: string },
) => {
  const name = port === 22 ? host : `[${host}]:${port}`
  const entry = `${name} ${hostKey.trim()}`
  const read = () => readFile(knownHosts, "utf8").catch(() => "")
  if ((await read()).split("\n").includes(entry)) return
  await run("ssh-keygen", ["-R", name, "-f", knownHosts])
  const others = await read()
  await mkdir(dirname(knownHosts), { recursive: true, mode: 0o700 })
  await appendFile(knownHosts, `${others === "" || others.endsWith("\n") ? "" : "\n"}${entry}\n`, { mode: 0o600 })
}
