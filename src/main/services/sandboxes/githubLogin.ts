import { constants, publicEncrypt } from "node:crypto"
import { Effect } from "effect"
import { GitHub } from "../GitHub.ts"
import { Settings } from "../Settings.ts"
import { type AnyHost, SandboxError } from "./hosts.ts"

const TIMEOUT_SECONDS = 60
const LOGIN_PATH = "/dev/shm/hinacode-gh-hosts.yml"
const KEY_PATH = "/dev/shm/hinacode-gh-key"
const GH_HOSTS = "~/.config/gh/hosts.yml"

export interface GitHubLogin {
  readonly user: string
  readonly token: string
}

export const machineGitHubLogin = Effect.gen(function* () {
  const github = yield* GitHub
  const auth = yield* github.auth
  if (auth.type !== "signedIn") return null
  return { user: auth.login, token: yield* github.token } satisfies GitHubLogin
}).pipe(Effect.orElseSucceed(() => null))

const createKey = `set -eu
umask 077
openssl genrsa -out ${KEY_PATH} 3072 2>/dev/null
openssl rsa -in ${KEY_PATH} -pubout 2>/dev/null
`

const openLogin = (sealed: string) => `set -eu
umask 077
trap 'rm -f ${KEY_PATH}' EXIT
printf %s '${sealed}' | base64 -d | openssl pkeyutl -decrypt -inkey ${KEY_PATH} -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256 -out ${LOGIN_PATH}
mkdir -p ~/.config/gh
ln -sfn ${LOGIN_PATH} ${GH_HOSTS}
gh auth setup-git --hostname github.com
`

const lostLogin = `[ "$(readlink ${GH_HOSTS})" = ${LOGIN_PATH} ] && [ ! -s ${LOGIN_PATH} ]`

const hostsFile = ({ user, token }: GitHubLogin) =>
  `github.com:\n    oauth_token: ${token}\n    user: ${user}\n    git_protocol: https\n`

export const sendGitHubLogin = (host: AnyHost, id: string, login: GitHubLogin) =>
  Effect.gen(function* () {
    const key = yield* host.exec(id, createKey, TIMEOUT_SECONDS)
    const sealed = yield* Effect.try({
      try: () =>
        publicEncrypt(
          { key: key.stdout, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
          Buffer.from(hostsFile(login)),
        ).toString("base64"),
      catch: () => new SandboxError({ message: "The sandbox could not prepare for this machine's GitHub login." }),
    })
    const settings = yield* Settings
    if (!(yield* settings.get).sandboxes.sendGitHubLogin) return false
    const { exitCode } = yield* host.exec(id, openLogin(sealed), TIMEOUT_SECONDS)
    if (exitCode !== 0)
      return yield* new SandboxError({
        message: `The sandbox could not take this machine's GitHub login (exit ${exitCode}).`,
      })
    return true
  })

const ownLogin = `[ -s ${GH_HOSTS} ] || gh auth token --hostname github.com >/dev/null 2>&1`

export const hasOwnGitHubLogin = (host: AnyHost, id: string) =>
  Effect.map(host.exec(id, ownLogin, TIMEOUT_SECONDS), ({ exitCode }) => exitCode === 0)

export const hasLostGitHubLogin = (host: AnyHost, id: string) =>
  Effect.map(host.exec(id, lostLogin, TIMEOUT_SECONDS), ({ exitCode }) => exitCode === 0)
