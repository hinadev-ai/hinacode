import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { Effect, Option } from "effect"
import { Command, Flag } from "effect/cli"
import { pairingText } from "../main/pairingText.ts"
import { cliSocketPath } from "../main/remote/cliSocketPath.ts"
import type { RemotePairing } from "../shared/domain.ts"
import { isAddressNotUpYet } from "../shared/remote.ts"
import { connect } from "./client.ts"
import { CliFailure, EXIT } from "./exit.ts"
import { DataDir } from "./session.ts"

export const cloudData = Effect.gen(function* () {
  const flag = Option.getOrUndefined(yield* DataDir)
  return flag ?? (process.env["HINACODE_USER_DATA"] || join(homedir(), ".hinacode-cloud"))
})

export const liveCloudPairing = (userData: string): Effect.Effect<Option.Option<RemotePairing>> =>
  Effect.scoped(
    Effect.gen(function* () {
      const client = yield* connect(cliSocketPath(resolve(userData)))
      const status = yield* client.call("remote.status", undefined)
      if (!status.listening && (status.listenError === null || !isAddressNotUpYet(status.listenError))) {
        return Option.none<RemotePairing>()
      }
      return Option.some(yield* client.call("remote.pairing", undefined))
    }),
  ).pipe(Effect.orElseSucceed(Option.none<RemotePairing>))

const runDaemon = (command: string, start: (daemon: typeof import("../main/daemon.ts")) => Promise<void>) =>
  Effect.tryPromise({
    try: () => import("../main/daemon.ts").then(start),
    catch: (error) =>
      new CliFailure({
        code: EXIT.failed,
        message: `${command}: ${error instanceof Error ? error.message : String(error)}`,
      }),
  })

const serve = Command.make(
  "serve",
  {
    port: Flag.Int("port").pipe(
      Flag.withMetavar("n"),
      Flag.withDescription("Port to listen on, or HINACODE_SERVE_PORT."),
      Flag.optional,
    ),
    host: Flag.String("host").pipe(
      Flag.withMetavar("host"),
      Flag.withDescription(
        "Address to bind, or HINACODE_SERVE_HOST. Defaults to private, every private-network address of this machine. Use 127.0.0.1 to reach the cloud only through the relay.",
      ),
      Flag.optional,
    ),
    resetPairing: Flag.Boolean("reset-pairing").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Replace the cloud's key and pairing secret and remove every device, so each must pair again, or HINACODE_SERVE_RESET_PAIRING=1.",
      ),
    ),
    relay: Flag.Boolean("relay").pipe(
      Flag.withDescription(
        "Reach the cloud from any network through the HinaCode relay, or HINACODE_SERVE_RELAY. --relay prints a URL to sign in and link it to your HinaCode account. --no-relay removes it.",
      ),
      Flag.optional,
    ),
  },
  (flags) =>
    Effect.flatMap(cloudData, (userData) =>
      runDaemon("serve", (daemon) =>
        daemon.serve(
          {
            port: Option.getOrUndefined(flags.port),
            host: Option.getOrUndefined(flags.host),
            relay: Option.getOrUndefined(Option.map(flags.relay, (on) => (on ? "on" : "off"))),
            resetPairing: flags.resetPairing,
          },
          userData,
        ),
      ),
    ),
).pipe(
  Command.withShortDescription("Run a HinaCode cloud on this machine."),
  Command.withDescription(
    "Run a HinaCode cloud: agents, worktrees and threads on this machine, driven from the desktop or phone app. A cloud installed with npm install -g installs new releases on its own once nothing is running; set HINACODE_SERVE_AUTO_UPDATE=0 to update it by hand. Data lives in HINACODE_USER_DATA, default ~/.hinacode-cloud.",
  ),
)

const pair = Command.make("pair", {}, () =>
  Effect.gen(function* () {
    const userData = yield* cloudData
    const live = yield* liveCloudPairing(userData)
    if (Option.isSome(live)) {
      const text = yield* Effect.tryPromise({
        try: () => pairingText(userData, live.value),
        catch: (error) =>
          new CliFailure({
            code: EXIT.failed,
            message: `pair: ${error instanceof Error ? error.message : String(error)}`,
          }),
      })
      return yield* Effect.sync(() => void process.stdout.write(text))
    }
    yield* runDaemon("pair", (daemon) => daemon.pair(userData))
  }),
).pipe(Command.withDescription("Print the pairing URLs and QR code of the cloud again, without restarting it."))

export const cloudCommands = [serve, pair] as const
