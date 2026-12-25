import { connect, isIPv4 } from "node:net"
import { userInfo } from "node:os"
import { Effect, Schema } from "effect"
import { isSwitchedOff, SshAccess } from "../shared/domain.ts"
import { isTailscaleHost } from "../shared/remote.ts"
import { isPrivateAddress, tailscaleAddress } from "./network.ts"
import { Environments, LocalAddresses } from "./services/Environments.ts"
import { Sandboxes } from "./services/sandboxes/Sandboxes.ts"
import type { SandboxError, SandboxSsh } from "./services/sandboxes/hosts.ts"
import { pinHostKey, publicKeyOf, readSshConfig } from "./sshConfig.ts"

const SSH_PORT = 22
const PROBE_TIMEOUT_MS = 2_000

const fail = (tag: string, message: string) => Effect.fail({ _tag: tag, message })

export const sshAccess = (): SshAccess => ({ user: userInfo().username, tailscaleAddress: tailscaleAddress() })

const answers = (host: string, port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect({ host, port })
    const finish = (open: boolean) => {
      clearTimeout(timer)
      socket.destroy()
      resolve(open)
    }
    const timer = setTimeout(() => finish(false), PROBE_TIMEOUT_MS)
    socket.once("connect", () => finish(true))
    socket.once("error", () => finish(false))
  })

export const firstAnswering = async (hosts: ReadonlyArray<string>, port = SSH_PORT): Promise<string | undefined> => {
  const open = await Promise.all(hosts.map((host) => answers(host, port)))
  return hosts.find((_, index) => open[index])
}

const SAFE_USER = /^\w[\w.-]*$/

export const isSafeUser = (user: string) => SAFE_USER.test(user)

export const sshCandidates = (
  { direct, tailscale }: { readonly direct: string | null; readonly tailscale: string | null },
  ownAddresses: ReadonlySet<string>,
): ReadonlyArray<string> => {
  const onTailnet = [...ownAddresses].some(isTailscaleHost)
  const candidates = [direct, tailscale !== null && onTailnet && isTailscaleHost(tailscale) ? tailscale : null]
  return [...new Set(candidates)].filter(
    (host): host is string => host !== null && isIPv4(host) && !ownAddresses.has(host),
  )
}

const HOST_KEY = /^(?:ssh|ecdsa)-[\w@.-]+ [A-Za-z0-9+/=]+$/

export const isUsableSandboxSsh = ({ user, host, port, hostKey }: SandboxSsh) =>
  isSafeUser(user) &&
  isIPv4(host) &&
  !isPrivateAddress(host) &&
  Number.isInteger(port) &&
  port >= 1 &&
  port <= 65535 &&
  HOST_KEY.test(hostKey)

const sandboxSshHost = (authorize: (publicKey: string) => Effect.Effect<SandboxSsh, SandboxError>, name: string) =>
  Effect.gen(function* () {
    const publicKey = yield* Effect.promise(async () => publicKeyOf(await readSshConfig()))
    if (publicKey === null) return yield* fail("NoSshKeyError", name)
    const ssh = yield* authorize(publicKey)
    if (!isUsableSandboxSsh(ssh)) return yield* fail("NoSshRouteError", name)
    const { hostKey, ...endpoint } = ssh
    yield* Effect.tryPromise({
      try: async () => pinHostKey((await readSshConfig(endpoint)).knownHosts, endpoint, hostKey),
      catch: (cause) => ({ _tag: "KnownHostsError", message: String(cause) }),
    })
    return endpoint
  })

export const sshHostOf = (environmentId: string) =>
  Effect.gen(function* () {
    const environments = yield* Environments
    const cloud = (yield* environments.list).clouds.find(({ id }) => id === environmentId)
    if (cloud === undefined) return yield* fail("NotFoundError", `No environment with id ${environmentId}`)
    if (isSwitchedOff(cloud.status)) return yield* fail("MachineStoppedError", cloud.name)
    const authorize = yield* Sandboxes.use((sandboxes) => sandboxes.sshAuthorizer(environmentId))
    if (authorize !== null) return yield* sandboxSshHost(authorize, cloud.name)
    const answer = yield* environments.forward(environmentId, { method: "network.ssh", payload: undefined })
    if ("error" in answer) {
      return answer.error.tag === "SchemaError"
        ? yield* fail("EnvironmentVersionMismatch", cloud.name)
        : yield* fail(answer.error.tag, answer.error.message)
    }
    const { user, tailscaleAddress: tailscale } = yield* Schema.decodeUnknownEffect(SshAccess)(answer.result)
    if (!isSafeUser(user)) return yield* fail("SshUserUnsupportedError", cloud.name)
    const direct = yield* environments.directAddress(environmentId)
    const candidates = sshCandidates({ direct, tailscale }, (yield* LocalAddresses)())
    const host = yield* Effect.promise(() => firstAnswering(candidates))
    return host === undefined ? yield* fail("NoSshRouteError", cloud.name) : { user, host, port: SSH_PORT }
  })
