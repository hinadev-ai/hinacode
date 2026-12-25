import { isSea } from "node:sea"
import source from "./command.mjs?raw"

export const SECRET_SUBCOMMAND = "secret-command"

export interface SecretEndpoint {
  readonly url: string
  readonly token: string
}

interface LauncherFile {
  readonly name: string
  readonly content: string
  readonly mode: number
}

const SCRIPT = "secret.mjs"

const quoted = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

const posixLauncher = (endpoint: SecretEndpoint, execPath: string, entry: string) => `#!/bin/sh
export HINACODE_SECRET_URL=${quoted(endpoint.url)} HINACODE_SECRET_TOKEN=${quoted(endpoint.token)} ELECTRON_RUN_AS_NODE=1
exec ${quoted(execPath)} ${entry} "$@"
`

const windowsLauncher = (endpoint: SecretEndpoint, execPath: string) =>
  [
    "@echo off",
    "setlocal",
    `set "HINACODE_SECRET_URL=${endpoint.url}"`,
    `set "HINACODE_SECRET_TOKEN=${endpoint.token}"`,
    'set "ELECTRON_RUN_AS_NODE=1"',
    `"${execPath}" "%~dp0${SCRIPT}" %*`,
    "",
  ].join("\r\n")

export const launcherName = process.platform === "win32" ? "secret.cmd" : "secret"

export const launcherFiles = (endpoint: SecretEndpoint): ReadonlyArray<LauncherFile> => {
  if (isSea()) {
    return [{ name: launcherName, content: posixLauncher(endpoint, process.execPath, SECRET_SUBCOMMAND), mode: 0o700 }]
  }
  const content =
    process.platform === "win32"
      ? windowsLauncher(endpoint, process.execPath)
      : posixLauncher(endpoint, process.execPath, `"$(dirname "$0")/${SCRIPT}"`)
  return [
    { name: SCRIPT, content: `${source}\nawait runWithSecrets(process.argv.slice(2))\n`, mode: 0o600 },
    { name: launcherName, content, mode: 0o700 },
  ]
}
