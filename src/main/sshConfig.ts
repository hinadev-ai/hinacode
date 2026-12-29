import { execFile } from "node:child_process"
import { appendFile, mkdir, readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

const COMMAND_TIMEOUT_MS = 5_000

export interface SshEndpoint {
  readonly user: string
  readonly host: string
  readonly port: number
}

const run = (command: string, args: ReadonlyArray<string>, env: NodeJS.ProcessEnv = process.env) =>
  new Promise<string>((resolve) => {
    execFile(command, args, { timeout: COMMAND_TIMEOUT_MS, env }, (error, stdout) => resolve(error ? "" : stdout))
  })

const inHome = (path: string) => (path.startsWith("~/") ? join(homedir(), path.slice(2)) : path)

const ANY_SANDBOX: SshEndpoint = { user: "user", host: "hinacode-sandbox", port: 22 }

export const readSshConfig = async ({ user, host, port }: SshEndpoint = ANY_SANDBOX) => {
  const settings = (await run("ssh", ["-G", "-p", String(port), "--", `${user}@${host}`])).split("\n").map((line) => {
    const [name = "", ...value] = line.trim().split(" ")
    return { name, value: value.join(" ") }
  })
  const valuesOf = (name: string) => settings.filter((setting) => setting.name === name).map(({ value }) => value)
  const [agent = "SSH_AUTH_SOCK"] = valuesOf("identityagent")
  const [knownHosts = "~/.ssh/known_hosts"] = (valuesOf("userknownhostsfile")[0] ?? "").split(" ").filter(Boolean)
  return {
    agent: agent === "none" ? null : agent === "SSH_AUTH_SOCK" ? "default" : inHome(agent),
    identitiesOnly: valuesOf("identitiesonly")[0] === "yes",
    identityFiles: valuesOf("identityfile").map(inHome),
    knownHosts: inHome(knownHosts),
  } as const
}
export type SshConfig = Awaited<ReturnType<typeof readSshConfig>>

const publicKeysIn = (text: string) =>
  text.split("\n").flatMap((line) => {
    const [type = "", key = ""] = line.trim().split(" ")
    return /^(?:ssh|ecdsa|sk)-/.test(type) && !type.includes("-cert-") && key !== "" ? [`${type} ${key}`] : []
  })

const agentKeys = (agent: string) =>
  run("ssh-add", ["-L"], agent === "default" ? process.env : { ...process.env, SSH_AUTH_SOCK: agent })

export const firstOfferedKey = (
  inAgent: ReadonlyArray<string>,
  inFiles: ReadonlyArray<string>,
  identitiesOnly: boolean,
): string | null =>
  inFiles.find((key) => inAgent.includes(key)) ?? (identitiesOnly ? undefined : inAgent[0]) ?? inFiles[0] ?? null

export const publicKeyOf = async ({ agent, identitiesOnly, identityFiles }: SshConfig): Promise<string | null> => {
  const files = identityFiles.map((path) => (path.endsWith(".pub") ? path : `${path}.pub`))
  const saved = await Promise.all(files.map((path) => readFile(path, "utf8").catch(() => "")))
  const inAgent = agent === null ? [] : publicKeysIn(await agentKeys(agent))
  return firstOfferedKey(inAgent, saved.flatMap(publicKeysIn), identitiesOnly)
}

export const pinHostKey = async (knownHosts: string, { host, port }: SshEndpoint, hostKey: string) => {
  const entry = `${port === 22 ? host : `[${host}]:${port}`} ${hostKey}`
  const current = await readFile(knownHosts, "utf8").catch(() => "")
  if (current.split("\n").includes(entry)) return
  await mkdir(dirname(knownHosts), { recursive: true, mode: 0o700 })
  await appendFile(knownHosts, `${current === "" || current.endsWith("\n") ? "" : "\n"}${entry}\n`, { mode: 0o600 })
}
